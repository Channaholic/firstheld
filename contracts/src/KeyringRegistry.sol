// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title KeyringRegistry
/// @notice Backend-free sync of an account's *encrypted* keyring: the vault master key wrapped
///         under each unlock method (passkey PRF, recovery key, ...). Without one of those unlock
///         secrets the blob is useless; it lets a fresh device restore the vault with only a
///         synced passkey or the printed recovery key.
/// @dev    Passkey discovery on a fresh device does NOT use a registry here (a first-come
///         credentialId -> account map could be squatted). Instead the client recovers the P-256
///         public key from a fresh WebAuthn assertion and derives the counterfactual smart
///         account address from it (see app/src/adapters/account/).
///         Only msg.sender can write its own keyring. No admin.
contract KeyringRegistry {
    uint256 public constant MAX_KEYRING = 2048;

    mapping(address account => bytes) private _keyrings;
    mapping(address account => uint64) public keyringVersion;

    event KeyringUpdated(address indexed account, uint64 version, bytes32 keyringHash);

    error EmptyKeyring();
    error KeyringTooLarge(uint256 size);

    function setKeyring(bytes calldata encryptedKeyring) external {
        if (encryptedKeyring.length == 0) revert EmptyKeyring();
        if (encryptedKeyring.length > MAX_KEYRING) revert KeyringTooLarge(encryptedKeyring.length);
        _keyrings[msg.sender] = encryptedKeyring;
        uint64 v = keyringVersion[msg.sender] + 1;
        keyringVersion[msg.sender] = v;
        emit KeyringUpdated(msg.sender, v, keccak256(encryptedKeyring));
    }

    function keyringOf(address account) external view returns (bytes memory) {
        return _keyrings[account];
    }
}
