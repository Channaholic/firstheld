// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {KeyringRegistry} from "../src/KeyringRegistry.sol";

contract KeyringRegistryTest is Test {
    KeyringRegistry reg;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        reg = new KeyringRegistry();
    }

    function test_setAndGet() public {
        vm.prank(alice);
        reg.setKeyring(hex"01020304");
        assertEq(reg.keyringOf(alice), hex"01020304");
        assertEq(reg.keyringVersion(alice), 1);
        assertEq(reg.keyringOf(bob).length, 0);
    }

    function test_overwriteBumpsVersion() public {
        vm.startPrank(alice);
        reg.setKeyring(hex"01");
        reg.setKeyring(hex"0203");
        vm.stopPrank();
        assertEq(reg.keyringOf(alice), hex"0203");
        assertEq(reg.keyringVersion(alice), 2);
    }

    function test_onlyOwnSlot() public {
        vm.prank(alice);
        reg.setKeyring(hex"aa");
        vm.prank(bob);
        reg.setKeyring(hex"bb");
        assertEq(reg.keyringOf(alice), hex"aa");
    }

    function test_rejectsEmpty() public {
        vm.expectRevert(KeyringRegistry.EmptyKeyring.selector);
        reg.setKeyring("");
    }

    function test_rejectsTooLarge() public {
        bytes memory big = new bytes(reg.MAX_KEYRING() + 1);
        vm.expectRevert(abi.encodeWithSelector(KeyringRegistry.KeyringTooLarge.selector, big.length));
        reg.setKeyring(big);
    }
}
