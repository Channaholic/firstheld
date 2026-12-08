// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ProofRegistry} from "../src/ProofRegistry.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {AccessGrants} from "../src/AccessGrants.sol";
import {KeyringRegistry} from "../src/KeyringRegistry.sol";
import {MockIdentityVerifier} from "../src/dev/MockIdentityVerifier.sol";
import {ZKPassportIdentityVerifier} from "../src/identity/ZKPassportIdentityVerifier.sol";
import {IZKPassportRootVerifier} from "../src/identity/ZKPassportTypes.sol";
import {IIdentityVerifier, IIdentityLookup} from "../src/interfaces/IIdentityVerifier.sol";

/// Usage:
///   local:   forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key <anvil key>
///   testnet: IDENTITY_VERIFIER=0x... forge script script/Deploy.s.sol --rpc-url $RPC --broadcast --private-key $PK
/// Env (identity, first match wins):
///   IDENTITY_VERIFIER   address of an existing IIdentityVerifier.
///   ZKPASSPORT_DOMAIN   deploy ZKPassportIdentityVerifier for this canonical app domain
///                       (+ ZKPASSPORT_SCOPE, ZKPASSPORT_ROOT, ZKPASSPORT_ALLOW_NON_SALTED).
///                       The ZKPassport root verifier exists on Base mainnet / Ethereum / Eth Sepolia only.
///   (none, chainid 31337) MockIdentityVerifier (DEV ONLY).
///   (none, elsewhere)     identity disabled: ProofRegistry stamps no nullifier.
contract Deploy is Script {
    function run() external {
        address verifier = vm.envOr("IDENTITY_VERIFIER", address(0));

        vm.startBroadcast();

        string memory zkDomain = vm.envOr("ZKPASSPORT_DOMAIN", string(""));
        if (verifier == address(0) && bytes(zkDomain).length > 0) {
            verifier = address(
                new ZKPassportIdentityVerifier(
                    IZKPassportRootVerifier(
                        vm.envOr("ZKPASSPORT_ROOT", address(0x1D000001000EFD9a6371f4d90bB8920D5431c0D8))
                    ),
                    zkDomain,
                    vm.envOr("ZKPASSPORT_SCOPE", string("vaultmark-idlink-v1")),
                    7 days,
                    vm.envOr("ZKPASSPORT_ALLOW_NON_SALTED", false)
                )
            );
            console2.log("ZKPassportIdentityVerifier:", verifier);
        }
        if (verifier == address(0) && block.chainid == 31337) {
            verifier = address(new MockIdentityVerifier());
            console2.log("MockIdentityVerifier (DEV ONLY):", verifier);
        }

        IdentityRegistry identity;
        if (verifier != address(0)) {
            identity = new IdentityRegistry(IIdentityVerifier(verifier));
        }
        ProofRegistry proofs = new ProofRegistry(IIdentityLookup(address(identity)));
        AccessGrants grants = new AccessGrants();
        KeyringRegistry keyrings = new KeyringRegistry();

        vm.stopBroadcast();

        console2.log("IdentityRegistry:", address(identity));
        console2.log("ProofRegistry:   ", address(proofs));
        console2.log("AccessGrants:    ", address(grants));
        console2.log("KeyringRegistry: ", address(keyrings));

        string memory obj = "deployment";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeUint(obj, "deployBlock", block.number);
        vm.serializeAddress(obj, "identityVerifier", verifier);
        vm.serializeAddress(obj, "identityRegistry", address(identity));
        vm.serializeAddress(obj, "accessGrants", address(grants));
        vm.serializeAddress(obj, "keyringRegistry", address(keyrings));
        string memory json = vm.serializeAddress(obj, "proofRegistry", address(proofs));
        vm.writeJson(json, string.concat("deployments/", vm.toString(block.chainid), ".json"));
    }
}
