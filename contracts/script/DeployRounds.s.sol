// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StocMoonRounds, IEligibility} from "../src/StocMoonRounds.sol";
import {OracleAdapter} from "../src/OracleAdapter.sol";

/// @notice Deploys the parimutuel rounds contract next to an existing StocMoon deployment. It reuses that
///         deployment's OracleAdapter (prices and proofs), USDC and the markets contract's eligibility allowlist.
///         No roles on the existing contracts are needed: the rounds contract only reads them.
///
///   forge script script/DeployRounds.s.sol --rpc-url base_sepolia --account deployer --broadcast --verify
///
/// Defaults (change later with setConfig): fee 3% of the losing pool, betting closes 10s before lock, minimum bet
/// 1 USDC, no maximum, rounds of 5m, 15m, 30m, 1H, 4H, 24H, 7D and 30D. Each round takes bets in the 180 seconds
/// before it starts (env ROUNDS_BETTING_WINDOW; fixed per deployment) and none while it runs.
contract DeployRounds is Script {
    function run() external returns (StocMoonRounds rounds) {
        string memory root = vm.projectRoot();
        string memory dep = vm.readFile(string.concat(root, "/deployments/", vm.toString(block.chainid), ".json"));
        OracleAdapter oracle = OracleAdapter(vm.parseJsonAddress(dep, ".oracleAdapter"));
        IERC20 usdc = IERC20(vm.parseJsonAddress(dep, ".usdc"));
        IEligibility eligibility = IEligibility(vm.parseJsonAddress(dep, ".markets"));

        vm.startBroadcast();
        (, address admin,) = vm.readCallers();
        rounds = new StocMoonRounds(usdc, oracle, eligibility, admin, uint32(vm.envOr("ROUNDS_BETTING_WINDOW", uint256(180))));
        vm.stopBroadcast();

        console2.log("StocMoonRounds deployed at:", address(rounds));
        console2.log("Send this address to finish the setup.");
    }
}
