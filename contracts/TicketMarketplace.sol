// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IEventTicket} from "./interfaces/IEventTicket.sol";
import {TicketLib} from "./libraries/TicketLib.sol";

// only resale venue, price capped at face value
contract TicketMarketplace is Ownable2Step, ReentrancyGuard {
    struct Listing {
        address seller;
        uint128 price;
        uint16 feeBps; // fee at listing time, the owner cannot raise it afterwards
        bool active;
    }

    IEventTicket public immutable ticketContract;
    uint16 public feeBps;
    address public feeRecipient;

    mapping(uint256 ticketId => Listing) private _listings;
    mapping(address seller => uint256) public pendingProceeds;
    uint256 public pendingFees;

    event TicketListed(uint256 indexed ticketId, address indexed seller, uint256 price);
    event ListingUpdated(uint256 indexed ticketId, address indexed seller, uint256 price);
    event ListingCancelled(uint256 indexed ticketId, address indexed seller);
    event TicketResold(
        uint256 indexed ticketId, address indexed seller, address indexed buyer, uint256 price, uint256 fee
    );
    event ProceedsWithdrawn(address indexed seller, uint256 amount);
    event FeesWithdrawn(address indexed recipient, uint256 amount);
    event FeeUpdated(uint16 feeBps);
    event FeeRecipientUpdated(address indexed recipient);

    error NotTicketOwner();
    error TicketNotResellable();
    error PriceAboveCap();
    error InvalidPrice();
    error ListingNotActive();
    error ListingExists();
    error WrongPrice();
    error NothingToWithdraw();
    error InvalidFee();
    error ZeroAddress();
    error TransferFailed();
    error DirectPaymentNotAllowed();
    error RenounceDisabled();

    constructor(address ticketAddress, address initialOwner, address initialFeeRecipient, uint16 initialFeeBps)
        Ownable(initialOwner)
    {
        if (ticketAddress == address(0) || initialFeeRecipient == address(0)) revert ZeroAddress();
        if (initialFeeBps > 1_000) revert InvalidFee();
        ticketContract = IEventTicket(ticketAddress);
        feeRecipient = initialFeeRecipient;
        feeBps = initialFeeBps;
    }

    // renouncing would lock fees and fee settings forever
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // cap checked here and again on buy
    function list(uint256 ticketId, uint256 price) external {
        if (price == 0) revert InvalidPrice();
        if (ticketContract.ownerOf(ticketId) != msg.sender) revert NotTicketOwner();
        if (!ticketContract.isTicketResellable(ticketId)) revert TicketNotResellable();
        if (_listings[ticketId].active) revert ListingExists();
        if (price > ticketContract.maxResalePrice(ticketId)) revert PriceAboveCap();

        _listings[ticketId] = Listing({seller: msg.sender, price: uint128(price), feeBps: feeBps, active: true});
        emit TicketListed(ticketId, msg.sender, price);
    }

    function updateListing(uint256 ticketId, uint256 price) external {
        Listing storage listing = _listings[ticketId];
        if (!listing.active) revert ListingNotActive();
        if (listing.seller != msg.sender) revert NotTicketOwner();
        if (price == 0) revert InvalidPrice();
        if (price > ticketContract.maxResalePrice(ticketId)) revert PriceAboveCap();

        listing.price = uint128(price);
        listing.feeBps = _min(listing.feeBps, feeBps); // never worse than at first listing
        emit ListingUpdated(ticketId, msg.sender, price);
    }

    function cancelListing(uint256 ticketId) external {
        Listing storage listing = _listings[ticketId];
        if (!listing.active) revert ListingNotActive();
        if (listing.seller != msg.sender) revert NotTicketOwner();

        listing.active = false;
        emit ListingCancelled(ticketId, msg.sender);
    }

    // seller and fee balances are pulled later
    function buy(uint256 ticketId) external payable nonReentrant {
        Listing storage listing = _listings[ticketId];
        if (!listing.active) revert ListingNotActive();
        if (msg.value != listing.price) revert WrongPrice();
        if (ticketContract.ownerOf(ticketId) != listing.seller) revert NotTicketOwner();
        if (!ticketContract.isTicketResellable(ticketId)) revert TicketNotResellable();
        if (listing.price > ticketContract.maxResalePrice(ticketId)) revert PriceAboveCap();

        uint256 price = listing.price;
        uint256 fee = TicketLib.computeFee(price, _min(listing.feeBps, feeBps));

        listing.active = false;
        pendingProceeds[listing.seller] += price - fee;
        pendingFees += fee;

        ticketContract.transferByMarketplace(listing.seller, msg.sender, ticketId);

        emit TicketResold(ticketId, listing.seller, msg.sender, price, fee);
    }

    function withdrawProceeds() external nonReentrant {
        uint256 amount = pendingProceeds[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingProceeds[msg.sender] = 0;

        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit ProceedsWithdrawn(msg.sender, amount);
    }

    function withdrawFees() external onlyOwner nonReentrant {
        uint256 amount = pendingFees;
        if (amount == 0) revert NothingToWithdraw();
        pendingFees = 0;

        (bool ok,) = payable(feeRecipient).call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit FeesWithdrawn(feeRecipient, amount);
    }

    function setFee(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > 1_000) revert InvalidFee();
        feeBps = newFeeBps;
        emit FeeUpdated(newFeeBps);
    }

    function setFeeRecipient(address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        feeRecipient = newRecipient;
        emit FeeRecipientUpdated(newRecipient);
    }

    function getListing(uint256 ticketId) external view returns (Listing memory) {
        return _listings[ticketId];
    }

    function quote(uint256 price) external view returns (uint256 fee, uint256 sellerAmount) {
        fee = TicketLib.computeFee(price, feeBps);
        sellerAmount = price - fee;
    }

    function _min(uint16 a, uint16 b) private pure returns (uint16) {
        return a < b ? a : b;
    }

    receive() external payable {
        revert DirectPaymentNotAllowed();
    }
}