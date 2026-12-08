// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessGrants} from "../src/AccessGrants.sol";

contract AccessGrantsTest is Test {
    AccessGrants grants;
    address alice = makeAddr("alice");
    address mallory = makeAddr("mallory");
    bytes32 constant G = keccak256("link-token");

    function setUp() public {
        grants = new AccessGrants();
        vm.warp(1_000_000);
    }

    function test_create_andActive() public {
        vm.prank(alice);
        grants.createGrant(G, uint64(block.timestamp + 1 days));
        assertTrue(grants.isActive(G, alice));
        AccessGrants.Grant memory g = grants.getGrant(G);
        assertEq(g.grantor, alice);
        assertEq(g.createdAt, 1_000_000);
    }

    function test_noExpiry() public {
        vm.prank(alice);
        grants.createGrant(G, 0);
        vm.warp(block.timestamp + 3650 days);
        assertTrue(grants.isActive(G, alice));
    }

    function test_expires() public {
        vm.prank(alice);
        grants.createGrant(G, uint64(block.timestamp + 1 hours));
        vm.warp(block.timestamp + 1 hours);
        assertFalse(grants.isActive(G, alice));
    }

    function test_wrongExpectedGrantorIsInactive() public {
        vm.prank(mallory);
        grants.createGrant(G, 0);
        // A link that claims to be from alice but whose grant was created by mallory is rejected.
        assertFalse(grants.isActive(G, alice));
    }

    function test_unknownGrantIsInactive() public view {
        assertFalse(grants.isActive(G, alice));
    }

    function test_create_revertsOnZeroId() public {
        vm.expectRevert(AccessGrants.ZeroGrantId.selector);
        grants.createGrant(bytes32(0), 0);
    }

    function test_create_revertsOnDuplicate() public {
        vm.prank(alice);
        grants.createGrant(G, 0);
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(AccessGrants.GrantExists.selector, G));
        grants.createGrant(G, 0);
    }

    function test_create_revertsOnPastExpiry() public {
        uint64 past = uint64(block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(AccessGrants.ExpiryInPast.selector, past));
        grants.createGrant(G, past);
    }

    function test_revoke_onlyGrantor() public {
        vm.prank(alice);
        grants.createGrant(G, 0);
        vm.prank(mallory);
        vm.expectRevert(AccessGrants.NotGrantor.selector);
        grants.revoke(G);
        vm.prank(alice);
        grants.revoke(G);
        assertFalse(grants.isActive(G, alice));
    }

    function test_revoke_twiceReverts() public {
        vm.startPrank(alice);
        grants.createGrant(G, 0);
        grants.revoke(G);
        vm.expectRevert(abi.encodeWithSelector(AccessGrants.AlreadyRevoked.selector, G));
        grants.revoke(G);
        vm.stopPrank();
    }

    function test_revoke_unknownReverts() public {
        vm.expectRevert(abi.encodeWithSelector(AccessGrants.UnknownGrant.selector, G));
        grants.revoke(G);
    }
}
