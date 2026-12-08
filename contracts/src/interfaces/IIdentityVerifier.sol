// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title IIdentityVerifier
/// @notice Pluggable verifier for zero-knowledge identity proofs (e.g. ZK passport proofs).
/// @dev Implementations MUST:
///      - verify the proof cryptographically (or revert),
///      - check that the proof is bound to `account` (so a proof seen in a mempool cannot be
///        replayed by somebody else to claim the identity), and
///      - return a scope-specific nullifier that never encodes raw document data
///        (name, document number, date of birth ...).
///      Returning bytes32(0) is treated as "invalid" by the IdentityRegistry.
interface IIdentityVerifier {
    function verify(address account, bytes calldata proof) external returns (bytes32 nullifier);
}

/// @notice Read-only view of the identity registry used by the ProofRegistry.
interface IIdentityLookup {
    function nullifierOf(address account) external view returns (bytes32);
}
