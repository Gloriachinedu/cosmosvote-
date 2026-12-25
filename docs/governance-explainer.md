# Governance Explainer

A plain-language guide to how governance works in this DAO — written for token holders and community members who want to understand the process without reading code.

> **Looking for technical details?** See [`docs/governance-model.md`](./governance-model.md) for the full specification, contract interfaces, and implementation notes.

---

## Table of Contents

1. [The Big Picture](#the-big-picture)
2. [How to Create a Proposal](#how-to-create-a-proposal)
3. [How Voting Power Works](#how-voting-power-works)
4. [How Quorum Is Calculated](#how-quorum-is-calculated)
5. [What Execution Means](#what-execution-means)
6. [The Full Lifecycle at a Glance](#the-full-lifecycle-at-a-glance)
7. [Glossary](#glossary)

---

## The Big Picture

Governance is how the community makes decisions together. Instead of one person or a small team deciding everything, token holders propose changes, discuss them, vote on them, and — if the vote passes — the changes are carried out automatically.

Think of it as a community-run organization with three simple stages:

```mermaid
flowchart LR
    A[Someone has an idea] --> B[Write a proposal]
    B --> C[Community discusses & votes]
    C --> D{Did it pass?}
    D -- Yes --> E[Changes are executed]
    D -- No --> F[Proposal is closed]
```

Every step is transparent: anyone can see proposals, votes, and outcomes. Nothing happens in secret, and no single person can push a change through alone.

---

## How to Create a Proposal

Anyone holding enough voting power can submit a proposal. A proposal is a written request to change something — for example, adjusting a fee, funding a project, or updating a rule.

### The steps

```mermaid
flowchart TD
    A[Have an idea] --> B[Discuss it with the community first]
    B --> C[Write a clear description of the change]
    C --> D[Check you meet the minimum voting power to propose]
    D --> E[Submit the proposal]
    E --> F[Proposal enters a review/discussion period]
    F --> G[Voting opens]
```

### What makes a good proposal

- **A clear title and summary** — what you want to change and why.
- **The specific action** — the exact change to be made if the proposal passes.
- **Discussion first** — talk it through with other members before submitting. Early feedback saves time and builds support.

### Things to know

- **Minimum threshold:** You need a minimum amount of voting power to submit a proposal. This prevents spam. The exact threshold is set by the DAO and can be found in the governance settings (see the technical doc for current values).
- **Discussion period:** After submission, there is a window for community review before voting begins. Use it to answer questions and refine the idea.
- **One proposal, one change:** Keep proposals focused. Bundling unrelated changes makes them harder to evaluate.

---

## How Voting Power Works

Voting power is the weight your vote carries. It is **not** simply one person, one vote — it is based on how many governance tokens you hold (or have been delegated to you).

### The core idea

```mermaid
flowchart LR
    A[Your token balance] --> C[Your voting power]
    B[Tokens delegated to you] --> C
    C --> D[Weight of your vote]
```

- **Hold tokens → get voting power.** The more tokens you hold, the more voting power you have.
- **Delegation.** If you don't want to vote yourself, you can delegate your voting power to someone you trust. They then vote with the combined weight. You can change or revoke a delegation at any time.
- **Snapshot at vote start.** Voting power is measured at a specific point — when the vote begins (or a defined snapshot block). Tokens bought *after* that point do not count for that vote. This prevents last-minute manipulation.

### Why it works this way

- **Skin in the game:** Those with more at stake have more say.
- **Delegation lowers the barrier:** Busy token holders can still have their voice heard through a trusted representative.
- **Snapshot prevents gaming:** You can't borrow tokens, vote, and return them to swing a result.

> **Technical note:** The exact snapshot mechanism, delegation rules, and any caps are described in [`docs/governance-model.md`](./governance-model.md).

---

## How Quorum Is Calculated

**Quorum** is the minimum amount of voting power that must participate for a vote to be valid. Without quorum, a vote is not binding — even if most of those who voted said "yes."

### Why quorum exists

It stops a tiny, unrepresentative group from passing changes simply because most people didn't show up. A decision only counts if enough of the community took part.

```mermaid
flowchart TD
    A[Voting closes] --> B[Add up all voting power that participated]
    B --> C{Is participation at or above quorum?}
    C -- No --> D[Vote is invalid — no change]
    C -- Yes --> E{Did more vote FOR than AGAINST?}
    E -- Yes --> F[Proposal passes]
    E -- No --> G[Proposal fails]
```

### How it is worked out

1. **Total eligible voting power** is measured at the snapshot.
2. **Quorum** is a set percentage of that total (for example, a share of all eligible tokens).
3. **Participation** is the sum of voting power that actually voted — for, against, or abstained, depending on the DAO's rules.
4. If participation **meets or exceeds** quorum, the vote is valid and the majority result stands. If not, the proposal does not pass.

### A simple example

- Total eligible voting power: **1,000 tokens**
- Quorum set at **20%** → **200 tokens** must participate
- If only **150 tokens** vote, the vote is **invalid** (below quorum)
- If **250 tokens** vote and **160** are "for" vs **90** "against", the proposal **passes**

> **Technical note:** The quorum percentage, whether abstentions count toward quorum, and how totals are computed are defined in [`docs/governance-model.md`](./governance-model.md).

---

## What Execution Means

**Execution** is the moment a passed proposal actually takes effect. Once a vote passes and meets quorum, the agreed change is carried out — often automatically, without anyone needing to manually implement it.

```mermaid
flowchart LR
    A[Proposal passes] --> B[Timelock / waiting period]
    B --> C[Change is executed]
    C --> D[The change is now live]
```

### What happens during execution

- **Automatic where possible.** Many changes (fund transfers, parameter updates) are carried out by the system itself once the vote passes.
- **Timelock / waiting period.** There is usually a short delay between passing and execution. This gives the community time to review the final outcome and, if something is wrong, react before it goes live.
- **Irreversible once done.** Execution applies the change for real. This is why the discussion and review stages matter.

### If a proposal fails

Nothing is executed. The proposal is closed, and anyone can submit a revised version later.

---

## The Full Lifecycle at a Glance

```mermaid
flowchart TD
    A[Idea & discussion] --> B[Submit proposal]
    B --> C[Review / discussion period]
    C --> D[Voting opens — snapshot taken]
    D --> E[Token holders vote or delegate]
    E --> F[Voting closes]
    F --> G{Quorum met?}
    G -- No --> H[Invalid — no change]
    G -- Yes --> I{Majority in favor?}
    I -- No --> J[Failed — no change]
    I -- Yes --> K[Passed]
    K --> L[Timelock / waiting period]
    L --> M[Executed — change is live]
```

---

## Glossary

| Term | Plain meaning |
|------|---------------|
| **Proposal** | A written request to make a specific change. |
| **Voting power** | The weight your vote carries, based on tokens held or delegated to you. |
| **Delegation** | Letting someone else vote with your voting power. |
| **Snapshot** | The moment voting power is measured for a vote. |
| **Quorum** | The minimum participation needed for a vote to count. |
| **Timelock** | A waiting period between a vote passing and the change taking effect. |
| **Execution** | Carrying out a passed proposal so the change becomes real. |

---

## Where to Learn More

- **Technical specification:** [`docs/governance-model.md`](./governance-model.md)
- **Questions?** Ask in the community channels — governance is meant to be understandable by everyone who holds a stake.