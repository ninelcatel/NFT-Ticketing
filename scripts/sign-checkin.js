const { ethers } = require("ethers");

async function main() {
  const rpcUrl = process.env.RPC_URL || "http://127.0.0.1:8545";
  const ticketAddress = process.env.TICKET_ADDRESS;
  const holderKey = process.env.HOLDER_PRIVATE_KEY;

  if (!ticketAddress || !holderKey) {
    throw new Error("Set TICKET_ADDRESS and HOLDER_PRIVATE_KEY");
  }

  const ticketId = process.argv[2];
  const nonce = process.argv[3] || String(Date.now());
  if (!ticketId) {
    throw new Error("Usage: node scripts/sign-checkin.js <ticketId> [nonce] [deadline]");
  }

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const holder = new ethers.Wallet(holderKey, provider);

  const abi = [
    "function ownerOf(uint256 ticketId) view returns (address)",
    "function getEventInfo(uint256 eventId) view returns (tuple(address organizer, uint128 faceValue, uint64 maxSupply, uint64 sold, uint64 startTime, uint64 endTime, address verifier, bool cancelled, bool proceedsWithdrawn, string name, string metadataURI))",
    "function getTicket(uint256 ticketId) view returns (tuple(uint64 eventId, uint128 faceValue, bool checkedIn, bool refunded))",
  ];
  const contract = new ethers.Contract(ticketAddress, abi, holder);

  const owner = await contract.ownerOf(ticketId);
  if (owner.toLowerCase() !== holder.address.toLowerCase()) {
    throw new Error(`Ticket ${ticketId} is owned by ${owner}, not ${holder.address}`);
  }

  const ticket = await contract.getTicket(ticketId);
  const event = await contract.getEventInfo(ticket.eventId);
  const deadline = process.argv[4] || String(Number(event.endTime));

  // EIP-712 typed data: the domain binds chain id and contract, the wallet shows every field
  const domain = {
    name: "EventTicket",
    version: "1",
    chainId: (await provider.getNetwork()).chainId,
    verifyingContract: ticketAddress,
  };
  const types = {
    CheckIn: [
      { name: "eventId", type: "uint256" },
      { name: "ticketId", type: "uint256" },
      { name: "holder", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
  };
  const message = {
    eventId: ticket.eventId,
    ticketId,
    holder: holder.address,
    nonce,
    deadline,
  };
  const signature = await holder.signTypedData(domain, types, message);

  const payload = {
    ticketId: String(ticketId),
    nonce: String(nonce),
    deadline: String(deadline),
    holder: holder.address,
    signature,
  };

  console.log(JSON.stringify(payload, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});