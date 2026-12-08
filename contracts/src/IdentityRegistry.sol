// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IIdentityVerifier, IIdentityLookup} from "./interfaces/IIdentityVerifier.sol";

/// @title IdentityRegistry
/// @notice Links a pseudonymous, scope-specific identity nullifier (from a ZK passport/ID proof)
///         to an account. No personal data is ever stored: only the opaque nullifier.
/// @dev    - One nullifier can be linked to at most one account at a time (sybil resistance).
///         - An account can re-link with a new nullifier (e.g. renewed passport). The previous
///           nullifier stays reserved for that account, so it cannot be reused elsewhere.
///         - `unlink()` releases the current nullifier. Past `IdentityLinked` events remain in
///           chain history forever (see docs/THREAT_MODEL.md, GDPR section).
///         - There is no admin and no upgradeability.
contract IdentityRegistry is IIdentityLookup {
    IIdentityVerifier public immutable verifier;

    /// @notice nullifier => account currently holding it
    mapping(bytes32 nullifier => address account) public accountOf;
    /// @notice account => its current nullifier (0 if none)
    mapping(address account => bytes32 nullifier) public override nullifierOf;
    /// @notice account => timestamp of the last successful link
    mapping(address account => uint64 timestamp) public verifiedAt;

    event IdentityLinked(address indexed account, bytes32 indexed nullifier, uint64 verifiedAt);
    event IdentityUnlinked(address indexed account, bytes32 indexed nullifier);

    error ZeroVerifier();
    error InvalidNullifier();
    error NullifierLinkedElsewhere(address account);
    error NotLinked();

    constructor(IIdentityVerifier verifier_) {
        if (address(verifier_) == address(0)) revert ZeroVerifier();
        verifier = verifier_;
    }

    /// @notice Verify `proof` for msg.sender and link the resulting nullifier.
    function link(bytes calldata proof) external returns (bytes32 nullifier) {
        nullifier = verifier.verify(msg.sender, proof);
        if (nullifier == bytes32(0)) revert InvalidNullifier();

        address holder = accountOf[nullifier];
        if (holder != address(0) && holder != msg.sender) revert NullifierLinkedElsewhere(holder);

        accountOf[nullifier] = msg.sender;
        nullifierOf[msg.sender] = nullifier;
        uint64 ts = uint64(block.timestamp);
        verifiedAt[msg.sender] = ts;
        emit IdentityLinked(msg.sender, nullifier, ts);
    }

    /// @notice Release the caller's current nullifier.
    function unlink() external {
        bytes32 nullifier = nullifierOf[msg.sender];
        if (nullifier == bytes32(0)) revert NotLinked();
        delete nullifierOf[msg.sender];
        delete verifiedAt[msg.sender];
        if (accountOf[nullifier] == msg.sender) delete accountOf[nullifier];
        emit IdentityUnlinked(msg.sender, nullifier);
    }
}
