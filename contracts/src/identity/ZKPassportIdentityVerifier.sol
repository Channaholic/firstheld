// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IIdentityVerifier} from "../interfaces/IIdentityVerifier.sol";
import {
    BoundData,
    IZKPassportHelper,
    IZKPassportRootVerifier,
    NullifierType,
    ProofVerificationParams
} from "./ZKPassportTypes.sol";

/// @title ZKPassportIdentityVerifier
/// @notice Adapts the ZKPassport root verifier to Vaultmark's IIdentityVerifier.
///         `proof` = abi.encode(ProofVerificationParams) as produced client-side from
///         `zkPassport.getSolidityVerifierParameters(...)` (mode "compressed-evm").
///
/// @dev Guards (the deployed root verifier is more permissive than its docs suggest):
///      1. domain/scope are pinned here, devMode is rejected, validity window is capped;
///      2. the unique identifier must be non-zero and of an allowed nullifier type
///         (SALTED; NON_SALTED only if explicitly allowed at deployment — see THREAT_MODEL.md);
///      3. only chip-signed credentials (verification method 100..199), no camera-only captures;
///      4. the proof must be bound to the calling account and this chain;
///      5. the helper is taken from the verifier's answer (it is versioned and upgradeable).
///      TRUST NOTE: the ZKPassport root verifier is admin-upgradable and pausable.
contract ZKPassportIdentityVerifier is IIdentityVerifier {
    IZKPassportRootVerifier public immutable rootVerifier;
    uint256 public immutable maxValiditySeconds;
    bool public immutable allowNonSalted;
    string public domain;
    string public scope;

    error DevModeProof();
    error ValidityTooLong(uint256 got);
    error WrongService();
    error ProofInvalid();
    error ZeroIdentifier();
    error NullifierTypeNotAllowed(NullifierType t);
    error NotChipSigned(uint256 method);
    error WrongBinding(address boundSender, uint256 boundChainId);

    constructor(
        IZKPassportRootVerifier rootVerifier_,
        string memory domain_,
        string memory scope_,
        uint256 maxValiditySeconds_,
        bool allowNonSalted_
    ) {
        rootVerifier = rootVerifier_;
        domain = domain_;
        scope = scope_;
        maxValiditySeconds = maxValiditySeconds_;
        allowNonSalted = allowNonSalted_;
    }

    function verify(address account, bytes calldata proof) external view returns (bytes32 nullifier) {
        ProofVerificationParams memory p = abi.decode(proof, (ProofVerificationParams));

        if (p.serviceConfig.devMode) revert DevModeProof();
        if (p.serviceConfig.validityPeriodInSeconds > maxValiditySeconds) {
            revert ValidityTooLong(p.serviceConfig.validityPeriodInSeconds);
        }
        if (
            keccak256(bytes(p.serviceConfig.domain)) != keccak256(bytes(domain))
                || keccak256(bytes(p.serviceConfig.scope)) != keccak256(bytes(scope))
        ) revert WrongService();

        (bool valid, bytes32 uid, IZKPassportHelper helper) = rootVerifier.verify(p);
        if (!valid) revert ProofInvalid();
        if (uid == bytes32(0)) revert ZeroIdentifier();

        bytes32[] memory pub = p.proofVerificationData.publicInputs;
        if (!helper.verifyScopes(pub, domain, scope)) revert WrongService();

        NullifierType t = helper.getNullifierType(pub);
        if (!(t == NullifierType.SALTED_NULLIFIER || (allowNonSalted && t == NullifierType.NON_SALTED_NULLIFIER))) {
            revert NullifierTypeNotAllowed(t);
        }

        uint256 method = helper.getVerificationMethod(pub);
        if (method < 100 || method > 199) revert NotChipSigned(method);

        BoundData memory b = helper.getBoundData(p.committedInputs);
        if (b.senderAddress != account || b.chainId != block.chainid) revert WrongBinding(b.senderAddress, b.chainId);

        return uid;
    }
}
