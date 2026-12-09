// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IEventTicket} from "./interfaces/IEventTicket.sol";
import {TicketLib} from "./libraries/TicketLib.sol";

// tickets are erc721, entry needs a holder signature (EIP-712, EOA or ERC-1271 wallet)
contract EventTicket is ERC721, Ownable2Step, EIP712, ReentrancyGuard, IEventTicket {
    struct Event {
        address organizer;
        uint128 faceValue;
        uint64 maxSupply;
        uint64 sold;
        uint64 startTime;
        uint64 endTime;
        address verifier;
        bool cancelled;
        bool proceedsWithdrawn;
        string name;
        string metadataURI;
    }

    struct Ticket {
        uint64 eventId;
        uint128 faceValue;
        bool checkedIn;
        bool refunded;
    }

    uint256 public eventCount;
    uint256 public nextTicketId = 1;

    mapping(uint256 eventId => Event) private _events;
    mapping(uint256 ticketId => Ticket) private _tickets;
    mapping(uint256 eventId => uint256) public eventBalance;
    mapping(bytes32 digest => bool) public usedDigests;

    address public marketplace;

    event EventCreated(
        uint256 indexed eventId,
        address indexed organizer,
        string name,
        uint256 faceValue,
        uint256 maxSupply,
        uint256 startTime,
        uint256 endTime,
        string metadataURI
    );
    event TicketPurchased(uint256 indexed eventId, uint256 indexed ticketId, address indexed buyer, uint256 price);
    event EventCancelled(uint256 indexed eventId);
    event RefundClaimed(uint256 indexed eventId, uint256 indexed ticketId, address indexed holder, uint256 amount);
    event TicketCheckedIn(uint256 indexed eventId, uint256 indexed ticketId, address indexed holder, address verifier);
    event ProceedsWithdrawn(uint256 indexed eventId, address indexed organizer, uint256 amount);
    event MarketplaceSet(address indexed marketplace);

    error EventNotFound();
    error EventNotActive();
    error SoldOut();
    error WrongPrice();
    error NotTicketOwner();
    error TicketNotFound();
    error AlreadyCheckedIn();
    error DeadlineExpired();
    error InvalidSignature();
    error NotVerifier();
    error AlreadyRefunded();
    error EventNotEnded();
    error EventIsCancelled();
    error NothingToWithdraw();
    error TransferNotAllowed();
    error TransferFailed();
    error MarketplaceAlreadySet();
    error InvalidEventWindow();
    error InvalidSupply();
    error InvalidPrice();
    error ZeroAddress();
    error DirectPaymentNotAllowed();
    error RenounceDisabled();

    modifier onlyMarketplace() {
        if (marketplace == address(0) || msg.sender != marketplace) revert TransferNotAllowed();
        _;
    }

    constructor(address initialOwner)
        ERC721("Event Ticket", "TIX")
        Ownable(initialOwner)
        EIP712("EventTicket", "1")
    {}

    // renouncing would lock escrowed proceeds forever
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // sales close when the event starts
    function createEvent(
        string calldata name,
        string calldata metadataURI,
        uint128 faceValue,
        uint64 maxSupply,
        uint64 startTime,
        uint64 endTime,
        address verifier
    ) external onlyOwner returns (uint256 eventId) {
        if (verifier == address(0)) revert ZeroAddress();
        if (faceValue == 0) revert InvalidPrice();
        if (maxSupply == 0) revert InvalidSupply();
        if (startTime <= block.timestamp || endTime <= startTime) revert InvalidEventWindow();

        eventId = ++eventCount;
        _events[eventId] = Event({
            organizer: msg.sender,
            faceValue: faceValue,
            maxSupply: maxSupply,
            sold: 0,
            startTime: startTime,
            endTime: endTime,
            verifier: verifier,
            cancelled: false,
            proceedsWithdrawn: false,
            name: name,
            metadataURI: metadataURI
        });

        emit EventCreated(eventId, msg.sender, name, faceValue, maxSupply, startTime, endTime, metadataURI);
    }

    // exact payment, held in escrow until the event ends
    function buyTicket(uint256 eventId) external payable nonReentrant returns (uint256 ticketId) {
        Event storage ev = _events[eventId];
        _requireEventForSale(ev);
        if (msg.value != ev.faceValue) revert WrongPrice();

        ticketId = nextTicketId++;
        ev.sold += 1;
        eventBalance[eventId] += msg.value;
        _issueTicket(ticketId, eventId, ev.faceValue, msg.sender);

        emit TicketPurchased(eventId, ticketId, msg.sender, msg.value);
    }

    // refunds stay pull based
    function cancelEvent(uint256 eventId) external onlyOwner {
        Event storage ev = _events[eventId];
        if (ev.organizer == address(0)) revert EventNotFound();
        if (ev.cancelled) revert EventIsCancelled();
        if (block.timestamp >= ev.startTime) revert EventNotActive();

        ev.cancelled = true;
        emit EventCancelled(eventId);
    }

    // cei order, burn before sending eth
    function claimRefund(uint256 ticketId) external nonReentrant {
        Ticket storage ticket = _tickets[ticketId];
        Event storage ev = _events[ticket.eventId];

        if (ev.organizer == address(0)) revert TicketNotFound();
        if (!ev.cancelled) revert EventNotActive();
        if (ticket.refunded) revert AlreadyRefunded();
        if (_ownerOf(ticketId) != msg.sender) revert NotTicketOwner();

        uint256 amount = ticket.faceValue;
        ticket.refunded = true;
        eventBalance[ticket.eventId] -= amount;
        _burn(ticketId);

        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit RefundClaimed(ticket.eventId, ticketId, msg.sender, amount);
    }

    // never available for cancelled events
    function withdrawEventProceeds(uint256 eventId) external onlyOwner nonReentrant {
        Event storage ev = _events[eventId];
        if (ev.organizer == address(0)) revert EventNotFound();
        if (ev.cancelled) revert EventIsCancelled();
        if (block.timestamp <= ev.endTime) revert EventNotEnded();
        if (ev.proceedsWithdrawn) revert NothingToWithdraw();

        uint256 amount = eventBalance[eventId];
        if (amount == 0) revert NothingToWithdraw();

        ev.proceedsWithdrawn = true;
        eventBalance[eventId] = 0;

        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit ProceedsWithdrawn(eventId, msg.sender, amount);
    }

    // holder signs, verifier submits, each digest is used once
    function checkIn(uint256 ticketId, uint256 nonce, uint256 deadline, bytes calldata signature) external {
        Ticket storage ticket = _tickets[ticketId];
        Event storage ev = _events[ticket.eventId];

        if (ev.organizer == address(0)) revert TicketNotFound();
        if (msg.sender != ev.verifier) revert NotVerifier();
        if (ev.cancelled) revert EventNotActive();
        if (ticket.checkedIn) revert AlreadyCheckedIn();
        if (block.timestamp < ev.startTime || block.timestamp > ev.endTime) revert EventNotActive();
        if (block.timestamp > deadline) revert DeadlineExpired();

        address holder = _ownerOf(ticketId);
        if (holder == address(0)) revert TicketNotFound();

        bytes32 digest = _checkinDigest(ticket.eventId, ticketId, holder, nonce, deadline);
        if (usedDigests[digest]) revert InvalidSignature();
        if (!SignatureChecker.isValidSignatureNow(holder, digest, signature)) revert InvalidSignature();

        usedDigests[digest] = true;
        ticket.checkedIn = true;

        emit TicketCheckedIn(ticket.eventId, ticketId, holder, msg.sender);
    }

    function checkinDigest(uint256 ticketId, uint256 nonce, uint256 deadline) external view returns (bytes32) {
        address holder = _ownerOf(ticketId);
        if (holder == address(0)) revert TicketNotFound();
        return _checkinDigest(_tickets[ticketId].eventId, ticketId, holder, nonce, deadline);
    }

    // direct transfers and approvals are blocked in _update
    function transferByMarketplace(address from, address to, uint256 ticketId) external onlyMarketplace {
        if (from == address(0) || to == address(0)) revert TransferNotAllowed();
        if (!isTicketResellable(ticketId)) revert TransferNotAllowed();
        _transfer(from, to, ticketId);
    }

    function setMarketplace(address marketplaceAddress) external onlyOwner {
        if (marketplaceAddress == address(0)) revert ZeroAddress();
        if (marketplace != address(0)) revert MarketplaceAlreadySet();
        marketplace = marketplaceAddress;
        emit MarketplaceSet(marketplaceAddress);
    }

    function ownerOf(uint256 tokenId) public view override(ERC721, IEventTicket) returns (address) {
        return super.ownerOf(tokenId);
    }

    function getEventInfo(uint256 eventId) external view returns (Event memory) {
        Event memory ev = _events[eventId];
        if (ev.organizer == address(0)) revert EventNotFound();
        return ev;
    }

    function getTicket(uint256 ticketId) external view returns (Ticket memory) {
        Ticket memory ticket = _tickets[ticketId];
        if (ticket.eventId == 0) revert TicketNotFound();
        return ticket;
    }

    function isCheckedIn(uint256 ticketId) external view returns (bool) {
        return _tickets[ticketId].checkedIn;
    }

    function eventCancelled(uint256 eventId) external view returns (bool) {
        return _events[eventId].cancelled;
    }

    function isTicketResellable(uint256 ticketId) public view override returns (bool) {
        if (_ownerOf(ticketId) == address(0)) return false;
        Ticket storage ticket = _tickets[ticketId];
        Event storage ev = _events[ticket.eventId];
        return !ticket.checkedIn && !ticket.refunded && !ev.cancelled && block.timestamp < ev.startTime;
    }

    function maxResalePrice(uint256 ticketId) public view override returns (uint256) {
        if (!isTicketResellable(ticketId)) return 0;
        return _tickets[ticketId].faceValue;
    }

    function resaleCap(uint256 faceValue) public pure returns (uint256) {
        return TicketLib.computeResaleCap(faceValue);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return _events[_tickets[tokenId].eventId].metadataURI;
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0) && msg.sender != marketplace) {
            revert TransferNotAllowed();
        }
        return super._update(to, tokenId, auth);
    }

    function _checkinDigest(uint256 eventId, uint256 ticketId, address holder, uint256 nonce, uint256 deadline)
        private
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(TicketLib.checkinStructHash(eventId, ticketId, holder, nonce, deadline));
    }

    function _issueTicket(uint256 ticketId, uint256 eventId, uint128 faceValue, address buyer) private {
        _tickets[ticketId] = Ticket({
            eventId: uint64(eventId),
            faceValue: faceValue,
            checkedIn: false,
            refunded: false
        });
        _safeMint(buyer, ticketId);
    }

    function _requireEventForSale(Event storage ev) private view {
        if (ev.organizer == address(0)) revert EventNotFound();
        if (ev.cancelled) revert EventNotActive();
        if (block.timestamp >= ev.startTime) revert EventNotActive();
        if (ev.sold >= ev.maxSupply) revert SoldOut();
    }

    receive() external payable {
        revert DirectPaymentNotAllowed();
    }
}