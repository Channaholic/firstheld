// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title AccessGrants
/// @notice Public, tamper-evident status registry for share links (expiry + revocation).
///
/// @dev    HONEST SCOPE: this contract does NOT hold or release keys. A share link carries the
///         decryption key in its URL fragment; the Firstheld viewer checks `isActive` before it
///         decrypts. This is *cooperative* enforcement: a recipient who already downloaded the
///         plaintext, or who runs modified software, keeps access to that version. Stronger,
///         non-cooperative revocation requires a threshold key-release network (see
///         docs/ARCHITECTURE.md, "KeyReleaseAdapter"). Revocation in Firstheld is therefore
///         paired with key rotation (re-encrypt + re-anchor) for future versions.
///
///         `grantId = keccak256(linkToken)` — the link token stays in the URL fragment, so the
///         chain does not reveal which file a grant belongs to or who received it.
contract AccessGrants {
    struct Grant {
        address grantor;
        uint64 createdAt;
        uint64 expiresAt; // 0 = no expiry
        bool revoked;
    }

    mapping(bytes32 grantId => Grant) private _grants;

    event GrantCreated(bytes32 indexed grantId, address indexed grantor, uint64 expiresAt);
    event GrantRevoked(bytes32 indexed grantId, address indexed grantor);

    error ZeroGrantId();
    error GrantExists(bytes32 grantId);
    error ExpiryInPast(uint64 expiresAt);
    error UnknownGrant(bytes32 grantId);
    error NotGrantor();
    error AlreadyRevoked(bytes32 grantId);

    function createGrant(bytes32 grantId, uint64 expiresAt) external {
        if (grantId == bytes32(0)) revert ZeroGrantId();
        if (_grants[grantId].grantor != address(0)) revert GrantExists(grantId);
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert ExpiryInPast(expiresAt);
        _grants[grantId] =
            Grant({grantor: msg.sender, createdAt: uint64(block.timestamp), expiresAt: expiresAt, revoked: false});
        emit GrantCreated(grantId, msg.sender, expiresAt);
    }

    function revoke(bytes32 grantId) external {
        Grant storage g = _grants[grantId];
        if (g.grantor == address(0)) revert UnknownGrant(grantId);
        if (g.grantor != msg.sender) revert NotGrantor();
        if (g.revoked) revert AlreadyRevoked(grantId);
        g.revoked = true;
        emit GrantRevoked(grantId, msg.sender);
    }

    function getGrant(bytes32 grantId) external view returns (Grant memory) {
        return _grants[grantId];
    }

    /// @notice True if the grant exists, was created by `expectedGrantor`, is not revoked and not expired.
    function isActive(bytes32 grantId, address expectedGrantor) external view returns (bool) {
        Grant memory g = _grants[grantId];
        if (g.grantor == address(0) || g.grantor != expectedGrantor || g.revoked) return false;
        return g.expiresAt == 0 || block.timestamp < g.expiresAt;
    }
}
