// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StocMoonRounds, IEligibility} from "../src/StocMoonRounds.sol";
import {OracleAdapter} from "../src/OracleAdapter.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockAggregator} from "./mocks/MockAggregator.sol";

contract MockEligibility is IEligibility {
    bool public eligibilityRequired;
    mapping(address => bool) public isEligible;

    function set(bool required, address who, bool ok) external {
        eligibilityRequired = required;
        isEligible[who] = ok;
    }
}

contract RoundsTest is Test {
    StocMoonRounds internal rounds;
    OracleAdapter internal oracle;
    MockUSDC internal usdc;
    MockAggregator internal feed;
    MockEligibility internal elig;

    address internal admin = makeAddr("admin");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal constant NVDA = address(0xA11CE0001);

    uint32 internal constant M5 = 5 minutes;
    uint32 internal constant WINDOW = 180;
    uint256 internal constant USDC = 1e6;
    uint64 internal L; // lock time of the round under test

    function setUp() public {
        vm.warp(1_800_000_000); // multiple of 300
        usdc = new MockUSDC();
        feed = new MockAggregator(8);
        feed.push(150e8, block.timestamp - 10);
        vm.startPrank(admin);
        oracle = new OracleAdapter(admin);
        oracle.configureAsset(NVDA, address(feed), 300, "NVDA");
        elig = new MockEligibility();
        rounds = new StocMoonRounds(usdc, oracle, elig, admin, WINDOW);
        vm.stopPrank();
        address[3] memory users = [alice, bob, carol];
        for (uint256 i; i < users.length; ++i) {
            usdc.mint(users[i], 1_000_000 * USDC);
            vm.prank(users[i]);
            usdc.approve(address(rounds), type(uint256).max);
        }
        _openBetting(M5);
        L = rounds.bettingLockTime(M5);
    }

    /// moves to the start of the next betting window for `d` (the 60s before its next round starts) and publishes
    /// a fresh price. (vm.getBlockTimestamp: under via-IR `block.timestamp` may be cached across a warp.)
    function _openBetting(uint32 d) internal {
        uint256 t = _moveToWindow(d);
        feed.push(150e8, t - 1);
    }

    function _moveToWindow(uint32 d) internal returns (uint256 t) {
        uint256 cycle = uint256(d) + WINDOW;
        t = (vm.getBlockTimestamp() / cycle + 1) * cycle;
        vm.warp(t);
    }

    function _bet(address who, bool up, uint256 amount) internal returns (uint256 id) {
        vm.prank(who);
        id = rounds.bet(NVDA, M5, L, 0, up, amount);
    }

    /// pushes the lock price just before lock, the close price just before close, and a round after close
    function _prices(int256 lockPx, int256 closePx) internal returns (uint80 lockR, uint80 closeR) {
        vm.warp(L - 2);
        lockR = feed.push(lockPx, block.timestamp);
        vm.warp(L + M5 - 2);
        closeR = feed.push(closePx, block.timestamp);
        vm.warp(L + M5 + 5);
        feed.push(closePx + 1, block.timestamp);
    }

    function _settle(uint256 id, uint80 lockR, uint80 closeR) internal {
        rounds.settle(id, lockR, lockR + 1, closeR, closeR + 1);
    }

    function _claim(address who, uint256 id) internal returns (uint256) {
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(who);
        return rounds.claim(ids);
    }

    // ---------------------------------------------------------------- betting rules

    function test_bettingWindowCycle() public {
        // betting window opens 60s before the round starts, on a (60 + 300)s cycle
        assertEq((L - WINDOW) % (M5 + WINDOW), 0);
        assertEq(L, vm.getBlockTimestamp() + WINDOW);
        _bet(alice, true, USDC);
        // inside the 10s cutoff: closed
        vm.warp(L - 10);
        assertEq(rounds.bettingLockTime(M5), 0);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.BettingClosed.selector, L));
        rounds.bet(NVDA, M5, L, 0, false, USDC);
        // while the round runs nobody can bet, on it or on the next one
        vm.warp(L + 100);
        feed.push(150e8, L + 100);
        assertEq(rounds.bettingLockTime(M5), 0);
        assertEq(rounds.cycleLockTime(M5), L);
        uint64 next = L + M5 + WINDOW;
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.BettingNotOpen.selector, next));
        rounds.bet(NVDA, M5, next, 0, false, USDC);
        // when the round ends, the next window opens for 60s
        vm.warp(L + M5);
        feed.push(150e8, L + M5);
        assertEq(rounds.bettingLockTime(M5), next);
        vm.prank(bob);
        rounds.bet(NVDA, M5, next, 0, false, USDC);
    }

    function test_firstBetStartsRound() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        StocMoonRounds.Round memory r = rounds.getRound(id);
        assertEq(r.asset, NVDA);
        assertEq(r.feed, address(feed));
        assertEq(r.lockTime, L);
        assertEq(r.feeBps, 300);
        assertEq(r.upPool, 10 * USDC);
        assertEq(rounds.roundsCount(), 1);
        _bet(bob, true, 5 * USDC);
        assertEq(rounds.roundsCount(), 1); // same round
        assertEq(rounds.getRound(id).upPool, 15 * USDC);
        assertEq(id, rounds.roundIdOf(NVDA, M5, L, 0));
    }

    function test_revert_offGridOrClosedOrEarly() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.NotOnGrid.selector, L + 1, M5));
        rounds.bet(NVDA, M5, L + 1, 0, true, USDC);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.BettingNotOpen.selector, L + M5 + WINDOW));
        rounds.bet(NVDA, M5, L + M5 + WINDOW, 0, true, USDC); // the round after next
        vm.warp(L - 10); // inside the 10s cutoff
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.BettingClosed.selector, L));
        rounds.bet(NVDA, M5, L, 0, true, USDC);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.DurationNotAllowed.selector, uint32(7)));
        rounds.bet(NVDA, 7, 7 * 300_000_000, 0, true, USDC);
        vm.stopPrank();
    }

    function test_revert_limitsPauseEligibilityStaleFeed() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.BetTooSmall.selector, USDC - 1, USDC));
        rounds.bet(NVDA, M5, L, 0, true, USDC - 1);

        vm.prank(admin);
        rounds.setConfig(300, 10, 1 days, USDC, 50 * USDC);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.BetTooLarge.selector, 51 * USDC, 50 * USDC));
        rounds.bet(NVDA, M5, L, 0, true, 51 * USDC);

        vm.prank(admin);
        rounds.setPaused(true);
        vm.prank(alice);
        vm.expectRevert(StocMoonRounds.Paused.selector);
        rounds.bet(NVDA, M5, L, 0, true, USDC);
        vm.prank(admin);
        rounds.setPaused(false);

        elig.set(true, alice, false);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.NotEligible.selector, alice));
        rounds.bet(NVDA, M5, L, 0, true, USDC);
        elig.set(false, alice, false);

        vm.warp(vm.getBlockTimestamp() + 400); // feed older than its 300s staleness
        _moveToWindow(M5);
        uint64 l2 = rounds.bettingLockTime(M5);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.NotTradable.selector, NVDA));
        rounds.bet(NVDA, M5, l2, 0, true, USDC);
    }

    // ---------------------------------------------------------------- settlement & payouts

    function test_upWins_feeFromLosersOnly() public {
        uint256 id = _bet(alice, true, 30 * USDC);
        _bet(bob, true, 10 * USDC);
        _bet(carol, false, 60 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 151e8);
        _settle(id, lr, cr);
        StocMoonRounds.Round memory r = rounds.getRound(id);
        assertEq(uint8(r.outcome), uint8(StocMoonRounds.Outcome.UP));
        assertEq(r.lockPrice, 150e8);
        assertEq(r.closePrice, 151e8);
        assertEq(r.fee, (60 * USDC * 300) / 10_000); // 1.8 USDC
        // winners share 60 - 1.8 = 58.2 in proportion 3:1
        assertEq(_claim(alice, id), 30 * USDC + (30 * USDC * (60 * USDC - 1_800_000)) / (40 * USDC)); // 73.65
        assertEq(rounds.claimable(id, bob), 10 * USDC + (10 * USDC * (60 * USDC - 1_800_000)) / (40 * USDC));
        assertEq(_claim(carol, id), 0);
        _claim(bob, id);
        assertEq(rounds.feesAccrued(), 1_800_000);
        assertGe(usdc.balanceOf(address(rounds)), rounds.feesAccrued());
    }

    function test_downWins() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 10 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 149e8);
        _settle(id, lr, cr);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.DOWN));
        assertEq(_claim(bob, id), 10 * USDC + 10 * USDC - 300_000);
        assertEq(_claim(alice, id), 0);
    }

    function test_tieRefundsEveryoneNoFee() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 25 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 150e8);
        _settle(id, lr, cr);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.REFUND));
        assertEq(_claim(alice, id), 10 * USDC);
        assertEq(_claim(bob, id), 25 * USDC);
        assertEq(rounds.feesAccrued(), 0);
    }

    function test_oneSidedRefundsWithoutProofs() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, true, 5 * USDC);
        vm.warp(L + M5 + 1);
        rounds.settle(id, 0, 0, 0, 0);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.REFUND));
        assertEq(_claim(alice, id), 10 * USDC);
        assertEq(_claim(bob, id), 5 * USDC);
    }

    function test_cannotSettleBeforeCloseOrTwice() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 10 * USDC);
        vm.warp(L + M5);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.NotClosed.selector, id));
        rounds.settle(id, 1, 2, 1, 2);
        (uint80 lr, uint80 cr) = _prices(150e8, 151e8);
        _settle(id, lr, cr);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.AlreadyFinal.selector, id));
        _settle(id, lr, cr);
    }

    function test_wrongProofsRevert() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 10 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 151e8);
        // using the close round as the lock round: it was published after the lock time
        vm.expectRevert();
        rounds.settle(id, cr, cr + 1, cr, cr + 1);
        // skipping a round: not the immediate successor
        vm.expectRevert();
        rounds.settle(id, lr - 1, lr + 1, cr, cr + 1);
    }

    function test_stalePricesInvalidateAfterWindow() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 20 * USDC);
        // no price around the lock: the latest round is far older than the 300s staleness
        vm.warp(L + M5 + 5);
        uint80 late = feed.push(151e8, block.timestamp);
        vm.expectRevert();
        rounds.settle(id, late - 1, late, late - 1, late);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.WindowOpen.selector, id));
        rounds.invalidate(id);
        vm.warp(L + M5 + 1 days + 1);
        rounds.invalidate(id);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.INVALID));
        assertEq(_claim(alice, id), 10 * USDC);
        assertEq(_claim(bob, id), 20 * USDC);
    }

    function test_doubleClaimPaysOnce_andClaimsWorkWhilePaused() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 10 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 151e8);
        _settle(id, lr, cr);
        vm.prank(admin);
        rounds.setPaused(true);
        uint256 first = _claim(alice, id);
        assertGt(first, 10 * USDC);
        assertEq(_claim(alice, id), 0);
        assertEq(rounds.claimable(id, alice), 0);
    }

    function test_batchClaimAcrossRounds() public {
        uint256 id1 = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 10 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 151e8);
        _settle(id1, lr, cr);
        // next round: one-sided -> refund
        L = rounds.bettingLockTime(M5);
        feed.push(151e8, block.timestamp);
        uint256 id2 = _bet(alice, false, 7 * USDC);
        vm.warp(L + M5 + 1);
        rounds.settle(id2, 0, 0, 0, 0);
        uint256[] memory ids = new uint256[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.prank(alice);
        uint256 total = rounds.claim(ids);
        assertEq(total, (10 * USDC + 10 * USDC - 300_000) + 7 * USDC);
    }

    function test_feeSnapshotAndAdminLimits() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        vm.prank(admin);
        rounds.setConfig(500, 10, 1 days, USDC, 0);
        assertEq(rounds.getRound(id).feeBps, 300); // existing round keeps its fee
        vm.prank(admin);
        vm.expectRevert(StocMoonRounds.InvalidConfig.selector);
        rounds.setConfig(300, WINDOW, 1 days, USDC, 0); // cutoff must be shorter than the betting window
        vm.prank(admin);
        vm.expectRevert(StocMoonRounds.InvalidConfig.selector);
        rounds.setConfig(501, 10, 1 days, USDC, 0);
        vm.prank(alice);
        vm.expectRevert();
        rounds.setConfig(0, 10, 1 days, USDC, 0);
    }

    function test_withdrawFees() public {
        uint256 id = _bet(alice, true, 10 * USDC);
        _bet(bob, false, 100 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 151e8);
        _settle(id, lr, cr);
        vm.prank(admin);
        rounds.withdrawFees(admin);
        assertEq(usdc.balanceOf(admin), 3 * USDC);
        _claim(alice, id);
        assertGe(usdc.balanceOf(address(rounds)), 0);
    }

    function test_getRoundsPaginates() public {
        _bet(alice, true, USDC);
        _openBetting(15 minutes);
        uint64 l15 = rounds.bettingLockTime(15 minutes);
        vm.prank(alice);
        rounds.bet(NVDA, 15 minutes, l15, 0, false, USDC);
        (uint256[] memory ids, StocMoonRounds.Round[] memory rs) = rounds.getRounds(0, 10);
        assertEq(ids.length, 2);
        assertEq(rs[1].duration, 15 minutes);
        (ids,) = rounds.getRounds(5, 10);
        assertEq(ids.length, 0);
    }

    // ---------------------------------------------------------------- fuzz

    /// Winners never get back less than their stake; total paid + fees never exceed the pot.
    function testFuzz_payoutsBackedAndWinnersNeverLose(uint96 a, uint96 b, uint96 c, bool upWins) public {
        uint256 sa = bound(uint256(a), USDC, 100_000 * USDC);
        uint256 sb = bound(uint256(b), USDC, 100_000 * USDC);
        uint256 sc = bound(uint256(c), USDC, 100_000 * USDC);
        uint256 id = _bet(alice, true, sa);
        _bet(bob, true, sb);
        _bet(carol, false, sc);
        (uint80 lr, uint80 cr) = _prices(150e8, upWins ? int256(151e8) : int256(149e8));
        _settle(id, lr, cr);
        uint256 pa = _claim(alice, id);
        uint256 pb = _claim(bob, id);
        uint256 pc = _claim(carol, id);
        if (upWins) {
            assertGe(pa, sa);
            assertGe(pb, sb);
            assertEq(pc, 0);
        } else {
            assertGe(pc, sc);
            assertEq(pa + pb, 0);
        }
        assertLe(pa + pb + pc + rounds.feesAccrued(), sa + sb + sc);
        assertGe(usdc.balanceOf(address(rounds)), rounds.feesAccrued());
    }

    // ---------------------------------------------------------------- target rounds

    function _betT(address who, int16 target, bool yes, uint256 amount) internal returns (uint256 id) {
        vm.prank(who);
        id = rounds.bet(NVDA, M5, L, target, yes, amount);
    }

    function test_target_hitExactlyAtThresholdPaysBig() public {
        uint256 id = _betT(alice, 100, true, 2 * USDC); // YES: +1% or more
        _betT(bob, 100, false, 20 * USDC); // NO
        assertTrue(id != rounds.roundIdOf(NVDA, M5, L, 0)); // separate pool from the UP/DOWN round
        assertEq(rounds.getRound(id).targetBps, 100);
        (uint80 lr, uint80 cr) = _prices(150e8, 151.5e8); // exactly +1.00%
        _settle(id, lr, cr);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.UP));
        // 2 + 2 × (20 − 0.6) / 2 = 21.4 USDC: a 10.7× payout
        assertEq(_claim(alice, id), 21_400_000);
        assertEq(_claim(bob, id), 0);
    }

    function test_target_missedByOneUnit() public {
        uint256 id = _betT(alice, 100, true, 2 * USDC);
        _betT(bob, 100, false, 20 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 151.5e8 - 1);
        _settle(id, lr, cr);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.DOWN));
        assertEq(_claim(alice, id), 0);
        assertEq(_claim(bob, id), 20 * USDC + 2 * USDC - 60_000); // NO wins the 2, minus 3% fee
    }

    function test_target_negative() public {
        uint256 id = _betT(alice, -200, true, 5 * USDC); // YES: −2% or more
        _betT(bob, -200, false, 5 * USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 147e8); // exactly −2%
        _settle(id, lr, cr);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.UP));
        assertGt(_claim(alice, id), 5 * USDC);

        L = rounds.bettingLockTime(M5);
        feed.push(147e8, block.timestamp);
        uint256 id2 = _betT(alice, -200, true, 5 * USDC);
        _betT(bob, -200, false, 5 * USDC);
        (lr, cr) = _prices(150e8, 147.0001e8); // a hair short of −2%
        _settle(id2, lr, cr);
        assertEq(uint8(rounds.getRound(id2).outcome), uint8(StocMoonRounds.Outcome.DOWN));
    }

    function test_target_noMoveIsNotATie() public {
        uint256 id = _betT(alice, 50, true, USDC);
        _betT(bob, 50, false, USDC);
        (uint80 lr, uint80 cr) = _prices(150e8, 150e8);
        _settle(id, lr, cr);
        assertEq(uint8(rounds.getRound(id).outcome), uint8(StocMoonRounds.Outcome.DOWN)); // target missed, NO wins
    }

    function test_target_allowlist() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StocMoonRounds.TargetNotAllowed.selector, int16(300)));
        rounds.bet(NVDA, M5, L, 300, true, USDC);
        assertTrue(rounds.targetEnabled(-50) && rounds.targetEnabled(200) && rounds.targetEnabled(0));
        vm.startPrank(admin);
        rounds.setTarget(300, true);
        vm.expectRevert(StocMoonRounds.InvalidConfig.selector);
        rounds.setTarget(5001, true);
        vm.expectRevert(StocMoonRounds.InvalidConfig.selector);
        rounds.setTarget(0, false);
        vm.stopPrank();
        _betT(alice, 300, true, USDC);
    }

    /// Target rounds: whatever the close, payouts are backed and winners never get back less than their stake.
    function testFuzz_targetPayoutsBacked(uint96 a, uint96 b, int64 move, uint8 tsel) public {
        int16[6] memory ts = [int16(50), -50, 100, -100, 200, -200];
        int16 t = ts[tsel % 6];
        uint256 sa = bound(uint256(a), USDC, 100_000 * USDC);
        uint256 sb = bound(uint256(b), USDC, 100_000 * USDC);
        int256 closePx = int256(150e8) + int256(bound(int256(move), -10e8, 10e8));
        uint256 id = _betT(alice, t, true, sa);
        _betT(bob, t, false, sb);
        (uint80 lr, uint80 cr) = _prices(150e8, closePx);
        _settle(id, lr, cr);
        uint256 pa = _claim(alice, id);
        uint256 pb = _claim(bob, id);
        bool yes = rounds.getRound(id).outcome == StocMoonRounds.Outcome.UP;
        if (yes) assertGe(pa, sa);
        else assertGe(pb, sb);
        assertLe(pa + pb + rounds.feesAccrued(), sa + sb);
    }
}
