// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {PoolDoctorLedger} from "../src/PoolDoctorLedger.sol";

/// Deploys the ledger with the deployer as the doctor (its ML-DSA-87 key must be registered).
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address doctor = vm.addr(pk);
        vm.startBroadcast(pk);
        PoolDoctorLedger ledger = new PoolDoctorLedger(doctor, "qorechain-diana");
        vm.stopBroadcast();
        console.log("PoolDoctorLedger", address(ledger));
        console.log("doctor", doctor);
    }
}
