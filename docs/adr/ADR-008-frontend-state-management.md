# ADR-008: Use Zustand for Frontend State Management

## Status

Accepted

## Date

2026-10-16

## Context

The CosmosVote frontend needs a client-side state management solution to handle:

- Wallet connection state and account balances
- Proposal data and voting state
- Transaction status and loading indicators
- User preferences and UI state

Wallet state was originally managed with React Context (`WalletContext.tsx`). As the number of consumers grew (header, proposal views, voting flows, transaction modals), the Context-based approach showed its limits: every consumer re-rendered whenever any part of the wallet state changed, and the provider tree became increasingly nested as more state slices were added. The team evaluated several options including React Context, Redux, and Jotai before choosing Zustand.

## Decision

Use Zustand as the primary state management library for the frontend, and migrate wallet state from React Context to a dedicated Zustand store (`store/walletStore.ts`). `WalletContext.tsx` is retained only as a thin compatibility layer that exposes the store through the existing context API so that consumers can be migrated incrementally.

## Rationale

- Zustand provides a minimal API with hooks-based access, avoiding the boilerplate of Redux
- Unlike React Context, Zustand doesn't cause unnecessary re-renders when only a slice of state changes
- The bundle size is significantly smaller than Redux (~1KB vs ~12KB for the full Redux toolkit)
- TypeScript support is first-class, with automatic type inference from store definitions
- The middleware ecosystem (persist, devtools, immer) covers all our needs without adding dependencies

## Alternatives Considered

### React Context

- **Pros:** No additional dependency; built into React; familiar to the team.
- **Cons:** Any update to the context value re-renders all consumers; splitting state into many providers leads to provider nesting and harder-to-follow data flow; no built-in persistence or devtools support.
- **Verdict:** Rejected. This was the status quo being migrated away from; it does not scale to the number of state slices the app now needs.

### Redux (Redux Toolkit)

- **Pros:** Mature ecosystem, strong devtools, well-understood patterns, predictable reducers.
- **Cons:** Significant boilerplate (slices, actions, reducers, provider setup); larger bundle size (~12KB for the full toolkit vs ~1KB for Zustand); more ceremony than the app's relatively small number of global state slices warrants.
- **Verdict:** Rejected. The overhead outweighs the benefits for this codebase.

### Jotai

- **Pros:** Fine-grained atomic reactivity; minimal re-renders; small bundle size.
- **Cons:** The atomic model adds conceptual complexity for an app with relatively few global state slices; state is spread across many atoms rather than co-located in stores, making it harder to reason about related state (e.g., wallet connection + balance + chain ID).
- **Verdict:** Rejected. Zustand's store-per-slice model maps more naturally onto the app's state shape.

## Consequences

- All global state lives in individual Zustand stores under `frontend/src/stores/` (wallet state in `store/walletStore.ts`)
- Components subscribe only to the state slices they need via selector hooks, minimizing re-renders
- `WalletContext.tsx` remains as a thin compatibility layer over `walletStore.ts`; new code should consume the store directly
- Persist middleware handles localStorage sync for wallet connection state
- DevTools middleware enables time-travel debugging during development
- New state slices should follow the existing store pattern (create + selector hooks) and be added under `frontend/src/stores/`
- Migration path for new state: define the store with `create`, expose selector hooks, and avoid adding new React Context providers for global state

## References

- [ADR-003: Live Balance Over Snapshot](./ADR-003-live-balance-over-snapshot.md) — wallet balance state is read from the Zustand wallet store rather than a snapshot
- `frontend/src/context/WalletContext.tsx` — compatibility layer over the wallet store
- `frontend/src/stores/walletStore.ts` — Zustand wallet store implementation
