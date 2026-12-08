// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IIdentityVerifier} from "../interfaces/IIdentityVerifier.sol";

/// @title MockIdentityVerifier — DEVELOPMENT ONLY
/// @notice Accepts a self-asserted proof `abi.encode(address account, bytes32 nullifier)`.
///         It checks the account binding but performs NO cryptographic identity verification.
///         The deploy script refuses to deploy it outside local chains (chainid 31337).
contract MockIdentityVerifier is IIdentityVerifier {
    error WrongAccount(address expected, address got);

    function verify(address account, bytes calldata proof) external pure returns (bytes32 nullifier) {
        (address bound, bytes32 n) = abi.decode(proof, (address, bytes32));
        if (bound != account) revert WrongAccount(account, bound);
        return n;
    }
}
