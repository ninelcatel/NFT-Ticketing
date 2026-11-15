// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

// minimal surface the marketplace needs
interface IEventTicket {
    function ownerOf(uint256 ticketId) external view returns (address);

    function maxResalePrice(uint256 ticketId) external view returns (uint256);

    function isTicketResellable(uint256 ticketId) external view returns (bool);

    function isCheckedIn(uint256 ticketId) external view returns (bool);

    function eventCancelled(uint256 eventId) external view returns (bool);

    function transferByMarketplace(address from, address to, uint256 ticketId) external;
}