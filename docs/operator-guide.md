# DAO Operator Guide

This guide is for people who run a DAO on CosmosVote and are not developers. It covers the
decisions you need to make, and what to watch once you are live. A technical colleague can
carry out the deployment using the [deployment guide](./deployment.md).

## Before you start

Agree on these with your community first:

- **Who the admin is.** The admin can cancel proposals, pause voting, carry out passed
  proposals, and upgrade the contract. Use a shared account that needs several people to
  approve each action, not one person's wallet. See the
  [shared admin guide](./admin-multisig-pattern.md).
- **What voting is for.** Decide which decisions go to a vote and which do not.
- **Where you will talk.** Pick one public place for proposals and announcements.

Do a full practice run on the Stellar test network before using real funds: create a
proposal, vote, close it, and carry it out. If you plan to hold shared funds, include a treasury
payment, and do not put real funds in the treasury until that payment has arrived.

## Choosing your settings

The suggestions below are starting points, not rules. Adjust them for your community.

| Setting | What it does | Suggested start | Can it change later? |
|---------|--------------|-----------------|----------------------|
| Voting token | The token that gives people votes | Your community token | Yes, when no proposals are active |
| Minimum balance to propose | Tokens someone needs to create a proposal | About 0.1% to 1% of all tokens | Yes |
| Waiting time between proposals | How long one person must wait before proposing again | One day | Yes |
| Minimum quorum | The lowest turnout any proposal may ask for, as a share of all tokens | 5% to 10% | No |
| Restrict admin voting | Stops the admin voting on proposals the admin created | On | Yes |
| Large-holder limit | Blocks a vote from anyone holding more than this share of all tokens | 25% to 50%, or off | No |
| Maximum active proposals | How many proposals can be open at once | 10 to 20 | No |
| Treasury | The contract that holds shared funds, if you have any | Leave out if you hold no funds | No |

"No" means there is no control for it; changing it needs a contract upgrade by a developer.

Some points that often catch people out:

- **Percentages are entered in hundredths of a percent.** Five percent is entered as 500.
- **Token amounts include decimal places.** Ask your technical colleague to confirm each amount.
- **Zero usually means "off".** For maximum active proposals, zero means the standard limit of 100.
- **Quorum counts everyone who takes part,** including people who abstain. If it is set too
  high, nothing will pass.
- **Check the large-holder limit against your real holders.** If a founder holds 40% and the
  limit is 25%, the founder cannot vote.

Each proposal also has its own voting period, from one minute to 30 days. Five to seven days
gives most communities enough time.

## Handing out tokens

When the token is created, the whole starting supply goes to the admin account. Until you
share it out, the admin holds all the votes.

1. **Write a plan and publish it.** List each group, its share, and why.
2. **Avoid giving any one person control.** Someone with more than half of the tokens can
   decide every vote alone.
3. **Check the addresses.** Send a small amount first, and ask the person to confirm it arrived.
4. **Hand out tokens before the first proposal.** Votes are counted from what each person held
   when the proposal was created. Tokens received later do not count for that proposal.
5. **Publish the final list** so that anyone can check it.

The token admin can create new tokens and remove tokens from any holder. Tell your community
who holds that power and when it would be used.

## Keeping watch

Ask your technical colleague to set up the [monitoring tool](./monitoring.md) and send its
alerts to a place more than one person reads. Before launch, trigger a test alert and confirm
that someone receives it.

| What to watch | Why it matters |
|---------------|----------------|
| Admin changes | An unexpected change may mean the admin account is compromised |
| New tokens created | This changes everyone's share of the vote |
| Large token transfers | Voting power may be gathering in one place |
| A sudden rush of votes | May be normal interest, or a coordinated effort |
| Cancelled proposals and pauses | Your community will ask why |

A simple routine:

- **Daily:** read the alerts and look at new proposals.
- **When voting ends:** make sure the proposal is closed, then carry it out if it passed.
- **Monthly:** review turnout, the largest holders, and the treasury balance.

## In an emergency

**First, know what a pause does.** Pausing governance stops new proposals, edits, voting, vote
changes, and closing of proposals. It does **not** stop the admin from carrying out proposals
that have already passed, and it does not stop token transfers; the token has its own pause.
Voting deadlines keep running during a pause.

| Situation | What to do |
|-----------|------------|
| Harmful or misleading proposal | Cancel it while it is still active, and give a reason. If it has already passed, do not carry it out. |
| Suspected fault or attack | Pause governance, and the token if needed. Contact your technical colleague, then tell your community. |
| Large holder blocked from voting | Their share is over the large-holder limit. Check that the holding is legitimate and discuss it openly. |
| Treasury payment fails | Nothing has been paid. Check the treasury balance and get technical help before trying again. |
| One admin signer's key is lost or stolen | Have the other signers replace that key at once. |
| Whole admin account is compromised | Pausing will not help, because the attacker can undo it. If you still have access, move the admin role to a safe account immediately. Get technical help and warn your community. |

Moving the admin role takes two steps: the current admin proposes the new account, and the new
account accepts. The old admin keeps control until then. Governance and the token have separate
admins, so move both.

After any emergency, publish what happened, what you did, and what will change. Report suspected
security faults privately, as described in the [security policy](../SECURITY.md).

## Launch checklist

- [ ] Practice run completed on the test network
- [ ] Settings agreed and published
- [ ] Admin is a shared account, and every signer has tested access
- [ ] Token plan published and tokens handed out
- [ ] Alerts tested and read by at least two people
- [ ] Emergency contacts written down
- [ ] First proposal is small and low-risk
