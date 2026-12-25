# System Architecture

This document provides an end-to-end view of the full system: the React frontend, the backend/notification service, the keeper service, notification delivery channels, and the Soroban governance and token contracts.

For component-level detail, see:

- [Notification Architecture](./architecture-notification.md)
- [Keeper Service](./keeper-service.md)
- [Notification Service](./notification-service.md)
- [Frontend Contract Flow](./frontend-contract-flow.md)

## End-to-End System Diagram

```mermaid
flowchart LR
    subgraph Client["Client Layer"]
        UI["React Frontend<br/>(browser)"]
        Wallet["Freighter / Wallet<br/>(browser extension)"]
    end

    subgraph Backend["Backend Services"]
        API["Backend API<br/>(REST + SSE)"]
        Notif["Notification Service<br/>(dispatcher / worker)"]
        Keeper["Keeper Service<br/>(automation worker)"]
    end

    subgraph Delivery["Notification Delivery Channels"]
        Email["Email<br/>(SMTP)"]
        Webhook["Webhooks<br/>(HTTPS POST)"]
        Push["In-App / Browser<br/>(SSE / WebSocket)"]
    end

    subgraph Chain["Stellar / Soroban"]
        RPC["Soroban JSON-RPC<br/>(RPC node)"]
        Horizon["Horizon API<br/>(event polling)"]
        Gov["Governance Contract<br/>(Soroban)"]
        Token["Token Contract<br/>(Soroban)"]
    end

    %% Frontend interactions
    UI -- "HTTPS / REST<br/>read state, submit actions" --> API
    API -- "HTTPS / REST<br/>JSON responses" --> UI
    UI -- "SSE / WebSocket<br/>live notifications & updates" --> API
    UI -- "Wallet signing<br/>(in-browser)" --> Wallet
    Wallet -- "Signed Soroban tx<br/>(Soroban JSON-RPC)" --> RPC

    %% Backend interactions
    API -- "Internal call / queue<br/>(HTTPS / REST)" --> Notif
    API -- "Read/write state<br/>(DB / cache)" --> Notif
    Notif -- "HTTPS / REST<br/>fetch subscriptions & prefs" --> API

    %% Keeper interactions
    Keeper -- "Soroban JSON-RPC<br/>submit keeper tx" --> RPC
    Keeper -- "Horizon event polling<br/>watch contract events" --> Horizon
    Keeper -- "HTTPS / REST<br/>report execution status" --> API

    %% Chain interactions
    RPC -- "Contract invocation" --> Gov
    RPC -- "Contract invocation" --> Token
    Horizon -- "Contract event stream" --> Gov
    Horizon -- "Contract event stream" --> Token

    %% Notification delivery
    Notif -- "Email / SMTP" --> Email
    Notif -- "Webhook / HTTPS POST" --> Webhook
    Notif -- "SSE / WebSocket" --> Push
    Push -- "SSE / WebSocket" --> UI

    %% Data flows
    Gov -. "Proposal / vote events" .-> Horizon
    Token -. "Transfer / balance events" .-> Horizon
    Horizon -. "Polled events" .-> Keeper
    Horizon -. "Polled events" .-> Notif
```

## Component Responsibilities

| Component | Responsibility | Protocols |
| --- | --- | --- |
| **React Frontend** | User interface for governance proposals, voting, token balances, and notification preferences. Signs transactions via wallet. | HTTPS/REST to backend, SSE/WebSocket for live updates, Soroban JSON-RPC via wallet |
| **Wallet (Freighter)** | Signs Soroban transactions in the browser. | Soroban JSON-RPC |
| **Backend API** | Serves REST endpoints, manages subscriptions/preferences, streams live updates, and coordinates with the notification service. | HTTPS/REST, SSE/WebSocket |
| **Notification Service** | Dispatches notifications to email, webhooks, and in-app channels based on events and user preferences. | HTTPS/REST (internal), SMTP, HTTPS webhook, SSE/WebSocket |
| **Keeper Service** | Polls Horizon for contract events and submits automated keeper transactions to Soroban. | Horizon event polling, Soroban JSON-RPC, HTTPS/REST |
| **Governance Contract** | On-chain proposal and voting logic. | Soroban JSON-RPC, emits events to Horizon |
| **Token Contract** | On-chain token balances and transfers. | Soroban JSON-RPC, emits events to Horizon |

## Key Data Flows

1. **User action flow:** The React frontend calls the Backend API over HTTPS/REST; write actions are signed by the wallet and submitted directly to Soroban via JSON-RPC.
2. **Event ingestion flow:** The Keeper Service and Notification Service poll Horizon for governance and token contract events.
3. **Automation flow:** The Keeper Service reacts to polled events and submits keeper transactions to Soroban via JSON-RPC, then reports status to the Backend API over HTTPS/REST.
4. **Notification flow:** The Notification Service fetches subscriptions/preferences from the Backend API, then delivers notifications via email (SMTP), webhooks (HTTPS POST), or in-app (SSE/WebSocket) to the React frontend.
5. **Live update flow:** The Backend API pushes real-time updates to the React frontend over SSE/WebSocket.

## Related Documentation

- [Notification Architecture](./architecture-notification.md) — notification pipeline, channels, and delivery guarantees.
- [Keeper Service](./keeper-service.md) — keeper polling, transaction submission, and retry behavior.
- [Notification Service](./notification-service.md) — subscription management and dispatch logic.
- [Frontend Contract Flow](./frontend-contract-flow.md) — how the frontend interacts with Soroban contracts.