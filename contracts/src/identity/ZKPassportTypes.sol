// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

// Vendored from zkpassport/zkpassport-packages (Apache-2.0),
// packages/registry-contracts/src/lib/Types.sol and IRootVerifier.sol (commit 2026-11-16),
// matching the root verifier deployed at 0x1D000001000EFD9a6371f4d90bB8920D5431c0D8
// (Sourcify-verified on Base 8453). Only the parts Firstheld needs.

struct ProofVerificationParams {
    bytes32 version;
    ProofVerificationData proofVerificationData;
    bytes committedInputs;
    ServiceConfig serviceConfig;
}

struct ProofVerificationData {
    bytes32 vkeyHash;
    bytes proof;
    bytes32[] publicInputs;
}

struct ServiceConfig {
    uint256 validityPeriodInSeconds;
    string domain;
    string scope;
    bool devMode;
}

struct BoundData {
    address senderAddress;
    uint256 chainId;
    string customData;
}

enum NullifierType {
    NON_SALTED_NULLIFIER,
    SALTED_NULLIFIER,
    NON_SALTED_MOCK_NULLIFIER,
    SALTED_MOCK_NULLIFIER,
    NONE_NULLIFIER
}

interface IZKPassportHelper {
    function getBoundData(bytes calldata committedInputs) external view returns (BoundData memory);
    function verifyScopes(bytes32[] calldata publicInputs, string calldata domain, string calldata scope)
        external
        view
        returns (bool);
    function getNullifierType(bytes32[] calldata publicInputs) external view returns (NullifierType);
    function getVerificationMethod(bytes32[] calldata publicInputs) external view returns (uint256);
}

interface IZKPassportRootVerifier {
    function verify(ProofVerificationParams calldata params)
        external
        view
        returns (bool valid, bytes32 uniqueIdentifier, IZKPassportHelper helper);
}
