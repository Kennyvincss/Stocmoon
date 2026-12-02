// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {OracleAdapter} from "./OracleAdapter.sol";

/// @notice Optional allowlist shared with StocMoonMarkets (same flag, same list).
interface IEligibility {
    function eligibilityRequired() external view returns (bool);
    function isEligible(address account) external view returns (bool);
}

/// @title StocMoonRounds
/// @notice Parimutuel UP/DOWN rounds on tokenized-stock reference prices. Every bet goes into the round's UP or DOWN
///         pool; when the round closes, the winning side shares the losing pool (minus a fee taken from the losing
///         pool only) pro rata to stake. Nobody seeds liquidity and nobody takes the other side of a trade except
///         other traders.
///
///         Rounds run in fixed cycles per (asset, duration) of `bettingWindow + duration` seconds (UTC epoch grid):
///         a betting window (default 60s) in which the next round takes bets — closing `betCutoff` seconds before
///         it starts — then the round itself, during which no bets are taken; the next betting window opens when it
///         ends. A round's lock (start) time is therefore `k × (bettingWindow + duration) + bettingWindow`. Its
///         opening price is the feed price in effect at the lock — unknown while betting — and its closing price the
///         one in effect at lock + duration. Both are proved by feed round
///         ids and verified through `OracleAdapter.priceAt`, so nobody can choose the settlement prices.
///
///         Two kinds of round share this machinery:
///         - UP/DOWN (`targetBps` = 0): UP wins if close > lock, DOWN if close < lock, a tie refunds everyone.
///         - Target (`targetBps` ≠ 0, e.g. +100 = "+1%"): YES (stored as the UP pool) wins if the close reaches
///           lock × (1 + targetBps/10000) — at or above it for a positive target, at or below for a negative one —
///           and NO (the DOWN pool) wins otherwise. Big targets are unlikely, so YES pays a large multiple of the
///           stake: leverage-style payouts with the loss capped at the stake and nothing borrowed.
///
///         A round has no storage until its first bet. One-sided rounds, UP/DOWN ties and rounds whose prices cannot
///         be proved within the resolution window refund every stake with no fee. Claims are never paused.
contract StocMoonRounds is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant CONFIG_ROLE = keccak256("CONFIG_ROLE");
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant TREASURY_ROLE = keccak256("TREASURY_ROLE");

    uint16 public constant MAX_FEE_BPS = 500; // 5% of the losing pool
    uint16 internal constant BPS = 10_000;
    int16 public constant MAX_TARGET_BPS = 5_000; // ±50%

    enum Outcome {
        NONE, // betting or awaiting settlement
        UP, // UP/DOWN round: close > lock · target round: target reached (YES)
        DOWN, // UP/DOWN round: close < lock · target round: target missed (NO)
        REFUND, // tie or one side empty: every stake back, no fee
        INVALID // prices not provable within the resolution window: every stake back, no fee
    }

    struct Round {
        address asset;
        address feed; // snapshotted at the first bet
        uint32 duration;
        uint64 lockTime;
        uint32 maxStaleness; // snapshotted
        uint16 feeBps; // snapshotted
        int16 targetBps; // 0 = UP/DOWN round; otherwise the move YES needs, in basis points of the start price
        Outcome outcome;
        uint32 index; // position in `roundIds`
        uint128 upPool;
        uint128 downPool;
        uint128 fee;
        int256 lockPrice;
        int256 closePrice;
    }

    struct Bet {
        uint128 up;
        uint128 down;
        bool claimed;
    }

    IERC20 public immutable usdc;
    OracleAdapter public immutable oracle;
    IEligibility public immutable eligibility;
    /// @notice Seconds before each round starts during which it takes bets (no bets while a round runs).
    uint32 public immutable bettingWindow;

    uint16 public feeBps = 300; // 3% of the losing pool
    uint32 public betCutoff = 10; // seconds before lock when betting stops
    uint32 public resolutionWindow = 1 days; // after close; then anyone can invalidate
    uint256 public minBet = 1e6; // 1 USDC
    uint256 public maxBet; // per bet; 0 = no limit
    bool public paused; // new bets only
    uint256 public feesAccrued;

    mapping(uint32 duration => bool) public durationEnabled;
    mapping(int16 targetBps => bool) public targetEnabled;
    mapping(uint256 id => Round) private _rounds;
    mapping(uint256 id => mapping(address user => Bet)) private _bets;
    uint256[] public roundIds;

    event RoundStarted(
        uint256 indexed id,
        address indexed asset,
        uint32 indexed duration,
        uint64 lockTime,
        int16 targetBps,
        address feed,
        uint32 index
    );
    event BetPlaced(
        uint256 indexed id, address indexed user, bool indexed isUp, uint256 amount, uint256 upPool, uint256 downPool
    );
    event RoundSettled(
        uint256 indexed id, Outcome outcome, int256 lockPrice, int256 closePrice, uint256 upPool, uint256 downPool, uint256 fee
    );
    event Claimed(uint256 indexed id, address indexed user, uint256 amount);
    event ConfigUpdated(uint16 feeBps, uint32 betCutoff, uint32 resolutionWindow, uint256 minBet, uint256 maxBet);
    event DurationUpdated(uint32 indexed duration, bool enabled);
    event TargetUpdated(int16 indexed targetBps, bool enabled);
    event PausedSet(bool paused);
    event FeesWithdrawn(address indexed to, uint256 amount);

    error DurationNotAllowed(uint32 duration);
    error TargetNotAllowed(int16 targetBps);
    error NotOnGrid(uint64 lockTime, uint32 duration);
    error BettingClosed(uint64 lockTime);
    error BettingNotOpen(uint64 lockTime);
    error BetTooSmall(uint256 amount, uint256 minBet);
    error BetTooLarge(uint256 amount, uint256 maxBet);
    error NotTradable(address asset);
    error NotEligible(address account);
    error Paused();
    error UnknownRound(uint256 id);
    error AlreadyFinal(uint256 id);
    error NotClosed(uint256 id);
    error WindowOpen(uint256 id);
    error NotFinal(uint256 id);
    error InvalidConfig();

    constructor(IERC20 usdc_, OracleAdapter oracle_, IEligibility eligibility_, address admin, uint32 bettingWindow_) {
        if (address(usdc_) == address(0) || address(oracle_) == address(0) || admin == address(0)) revert InvalidConfig();
        if (bettingWindow_ <= betCutoff || bettingWindow_ > 1 days) revert InvalidConfig();
        bettingWindow = bettingWindow_;
        usdc = usdc_;
        oracle = oracle_;
        eligibility = eligibility_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(CONFIG_ROLE, admin);
        _grantRole(GUARDIAN_ROLE, admin);
        _grantRole(TREASURY_ROLE, admin);
        uint32[8] memory d = [uint32(5 minutes), 15 minutes, 30 minutes, 1 hours, 4 hours, 1 days, 7 days, 30 days];
        for (uint256 i; i < d.length; ++i) {
            durationEnabled[d[i]] = true;
            emit DurationUpdated(d[i], true);
        }
        targetEnabled[0] = true; // UP/DOWN
        int16[6] memory t = [int16(50), -50, 100, -100, 200, -200]; // ±0.5%, ±1%, ±2%
        for (uint256 i; i < t.length; ++i) {
            targetEnabled[t[i]] = true;
            emit TargetUpdated(t[i], true);
        }
        emit ConfigUpdated(feeBps, betCutoff, resolutionWindow, minBet, maxBet);
    }

    // ---------------------------------------------------------------- views

    function roundIdOf(address asset, uint32 duration, uint64 lockTime, int16 targetBps) public pure returns (uint256) {
        return uint256(keccak256(abi.encode(asset, duration, lockTime, targetBps)));
    }

    /// @notice Start (lock) time of the round of the current cycle for `duration`: bets are open while
    ///         `lockTime - bettingWindow <= now < lockTime - betCutoff`; after that the round runs until
    ///         `lockTime + duration` and the next cycle begins.
    function cycleLockTime(uint32 duration) public view returns (uint64) {
        uint256 cycle = uint256(duration) + bettingWindow;
        return uint64((block.timestamp / cycle) * cycle + bettingWindow);
    }

    /// @notice Start time of the round taking bets for `duration` right now, or 0 while no round takes bets
    ///         (a round is running, or the window is inside its cutoff).
    function bettingLockTime(uint32 duration) public view returns (uint64) {
        uint64 lock = cycleLockTime(duration);
        return block.timestamp + betCutoff < lock ? lock : 0;
    }

    function getRound(uint256 id) external view returns (Round memory) {
        return _rounds[id];
    }

    function betOf(uint256 id, address user) external view returns (Bet memory) {
        return _bets[id][user];
    }

    function roundsCount() external view returns (uint256) {
        return roundIds.length;
    }

    /// @notice Rounds by index (in order of their first bet), for keepers and UIs.
    function getRounds(uint256 from, uint256 count) external view returns (uint256[] memory ids, Round[] memory out) {
        uint256 n = roundIds.length;
        if (from >= n) return (ids, out);
        if (count > n - from) count = n - from;
        ids = new uint256[](count);
        out = new Round[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = roundIds[from + i];
            out[i] = _rounds[ids[i]];
        }
    }

    /// @notice USDC `user` can claim from round `id` now (0 while unsettled or already claimed).
    function claimable(uint256 id, address user) public view returns (uint256) {
        Round storage r = _rounds[id];
        Bet storage b = _bets[id][user];
        if (b.claimed || r.outcome == Outcome.NONE) return 0;
        return _payout(r, b);
    }

    // ---------------------------------------------------------------- betting

    /// @notice Bet `amount` USDC for the round of `asset`/`duration`/`targetBps` locking at `lockTime`. `isUp` = UP in an
    ///         UP/DOWN round (`targetBps` 0), YES ("the target is reached") in a target round.
    function bet(address asset, uint32 duration, uint64 lockTime, int16 targetBps, bool isUp, uint256 amount)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (paused) revert Paused();
        if (!durationEnabled[duration]) revert DurationNotAllowed(duration);
        if (!targetEnabled[targetBps]) revert TargetNotAllowed(targetBps);
        if (lockTime < bettingWindow || (lockTime - bettingWindow) % (uint256(duration) + bettingWindow) != 0) {
            revert NotOnGrid(lockTime, duration);
        }
        if (block.timestamp + betCutoff >= lockTime) revert BettingClosed(lockTime);
        if (block.timestamp < lockTime - bettingWindow) revert BettingNotOpen(lockTime);
        if (amount < minBet) revert BetTooSmall(amount, minBet);
        if (maxBet != 0 && amount > maxBet) revert BetTooLarge(amount, maxBet);
        if (address(eligibility) != address(0) && eligibility.eligibilityRequired() && !eligibility.isEligible(msg.sender)) {
            revert NotEligible(msg.sender);
        }
        if (!oracle.isTradable(asset)) revert NotTradable(asset);

        id = roundIdOf(asset, duration, lockTime, targetBps);
        Round storage r = _rounds[id];
        if (r.feed == address(0)) {
            OracleAdapter.Asset memory a = oracle.requireActive(asset);
            r.asset = asset;
            r.feed = a.feed;
            r.duration = duration;
            r.lockTime = lockTime;
            r.maxStaleness = a.maxStaleness;
            r.feeBps = feeBps;
            r.targetBps = targetBps;
            r.index = uint32(roundIds.length);
            roundIds.push(id);
            emit RoundStarted(id, asset, duration, lockTime, targetBps, a.feed, r.index);
        }

        usdc.safeTransferFrom(msg.sender, address(this), amount);
        Bet storage b = _bets[id][msg.sender];
        if (isUp) {
            r.upPool += uint128(amount);
            b.up += uint128(amount);
        } else {
            r.downPool += uint128(amount);
            b.down += uint128(amount);
        }
        emit BetPlaced(id, msg.sender, isUp, amount, r.upPool, r.downPool);
    }

    // ---------------------------------------------------------------- settlement

    /// @notice Settles a closed round. `lockRound`/`lockNext` prove the feed round in effect at the lock time and
    ///         `closeRound`/`closeNext` the one at the close time (`next` = immediate successor, or 0 if the round is
    ///         the feed's latest). One-sided rounds settle as REFUND without proofs. Callable by anyone.
    function settle(uint256 id, uint80 lockRound, uint80 lockNext, uint80 closeRound, uint80 closeNext) external {
        Round storage r = _rounds[id];
        if (r.feed == address(0)) revert UnknownRound(id);
        if (r.outcome != Outcome.NONE) revert AlreadyFinal(id);
        uint256 closeTime = uint256(r.lockTime) + r.duration;
        if (block.timestamp <= closeTime) revert NotClosed(id);

        if (r.upPool == 0 || r.downPool == 0) {
            _final(id, r, Outcome.REFUND, 0, 0);
            return;
        }
        (int256 lockPrice,) = oracle.priceAt(r.feed, lockRound, lockNext, r.lockTime, r.maxStaleness);
        (int256 closePrice,) = oracle.priceAt(r.feed, closeRound, closeNext, closeTime, r.maxStaleness);
        Outcome o;
        if (r.targetBps == 0) {
            o = closePrice > lockPrice ? Outcome.UP : closePrice < lockPrice ? Outcome.DOWN : Outcome.REFUND;
        } else {
            // exact integer comparison: close × 10000 against lock × (10000 + target)
            int256 lhs = closePrice * int256(uint256(BPS));
            int256 rhs = lockPrice * (int256(uint256(BPS)) + r.targetBps);
            bool hit = r.targetBps > 0 ? lhs >= rhs : lhs <= rhs;
            o = hit ? Outcome.UP : Outcome.DOWN;
        }
        if (o == Outcome.UP || o == Outcome.DOWN) {
            uint128 losing = o == Outcome.UP ? r.downPool : r.upPool;
            r.fee = uint128((uint256(losing) * r.feeBps) / BPS);
            feesAccrued += r.fee;
        }
        _final(id, r, o, lockPrice, closePrice);
    }

    /// @notice After the resolution window, anyone can void a round whose prices could not be proved.
    function invalidate(uint256 id) external {
        Round storage r = _rounds[id];
        if (r.feed == address(0)) revert UnknownRound(id);
        if (r.outcome != Outcome.NONE) revert AlreadyFinal(id);
        if (block.timestamp <= uint256(r.lockTime) + r.duration + resolutionWindow) revert WindowOpen(id);
        _final(id, r, Outcome.INVALID, 0, 0);
    }

    function _final(uint256 id, Round storage r, Outcome o, int256 lockPrice, int256 closePrice) internal {
        r.outcome = o;
        r.lockPrice = lockPrice;
        r.closePrice = closePrice;
        emit RoundSettled(id, o, lockPrice, closePrice, r.upPool, r.downPool, r.fee);
    }

    // ---------------------------------------------------------------- claims (never paused)

    /// @notice Claims winnings and refunds from final rounds; rounds with nothing to claim are skipped.
    function claim(uint256[] calldata ids) external nonReentrant returns (uint256 total) {
        for (uint256 i; i < ids.length; ++i) {
            Round storage r = _rounds[ids[i]];
            Bet storage b = _bets[ids[i]][msg.sender];
            if (r.outcome == Outcome.NONE || b.claimed || (b.up == 0 && b.down == 0)) continue;
            uint256 amount = _payout(r, b);
            b.claimed = true;
            total += amount;
            emit Claimed(ids[i], msg.sender, amount);
        }
        if (total > 0) usdc.safeTransfer(msg.sender, total);
    }

    /// @dev Winners: stake + stake × (losingPool − fee) / winningPool (rounded down; dust stays in the contract).
    ///      Losers: 0. REFUND/INVALID: the full stake.
    function _payout(Round storage r, Bet storage b) internal view returns (uint256) {
        if (r.outcome == Outcome.REFUND || r.outcome == Outcome.INVALID) return uint256(b.up) + b.down;
        (uint256 stake, uint256 winning, uint256 losing) =
            r.outcome == Outcome.UP ? (uint256(b.up), uint256(r.upPool), uint256(r.downPool)) : (uint256(b.down), uint256(r.downPool), uint256(r.upPool));
        if (stake == 0) return 0;
        return stake + (stake * (losing - r.fee)) / winning;
    }

    // ---------------------------------------------------------------- admin (evented; never changes existing rounds)

    function setConfig(uint16 feeBps_, uint32 betCutoff_, uint32 resolutionWindow_, uint256 minBet_, uint256 maxBet_)
        external
        onlyRole(CONFIG_ROLE)
    {
        if (
            feeBps_ > MAX_FEE_BPS || minBet_ == 0 || resolutionWindow_ < 1 hours || (maxBet_ != 0 && maxBet_ < minBet_)
                || betCutoff_ >= bettingWindow
        ) {
            revert InvalidConfig();
        }
        feeBps = feeBps_;
        betCutoff = betCutoff_;
        resolutionWindow = resolutionWindow_;
        minBet = minBet_;
        maxBet = maxBet_;
        emit ConfigUpdated(feeBps_, betCutoff_, resolutionWindow_, minBet_, maxBet_);
    }

    function setTarget(int16 targetBps, bool enabled) external onlyRole(CONFIG_ROLE) {
        if (targetBps == 0 || targetBps > MAX_TARGET_BPS || targetBps < -MAX_TARGET_BPS) revert InvalidConfig();
        targetEnabled[targetBps] = enabled;
        emit TargetUpdated(targetBps, enabled);
    }

    function setDuration(uint32 duration, bool enabled) external onlyRole(CONFIG_ROLE) {
        if (duration == 0) revert InvalidConfig();
        durationEnabled[duration] = enabled;
        emit DurationUpdated(duration, enabled);
    }

    /// @notice Stops new bets only; settlement, invalidation and claims keep working.
    function setPaused(bool paused_) external onlyRole(GUARDIAN_ROLE) {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function withdrawFees(address to) external onlyRole(TREASURY_ROLE) {
        uint256 amount = feesAccrued;
        feesAccrued = 0;
        usdc.safeTransfer(to, amount);
        emit FeesWithdrawn(to, amount);
    }
}
