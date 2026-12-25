import React, { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import ProposalCard from './ProposalCard';
import { useProposals } from '../hooks/useProposals';
import type { Proposal } from '../types/proposal';

const STELLAR_EXPLORER_BASE_URL = 'https://stellar.expert/explorer/public/account';

const ProposerProfile: React.FC = () => {
  const { address } = useParams<{ address: string }>();
  const { proposals, loading, error } = useProposals();

  const proposerProposals = useMemo<Proposal[]>(() => {
    if (!address || !proposals) {
      return [];
    }

    return proposals
      .filter(
        (proposal) =>
          typeof proposal.proposer === 'string' &&
          proposal.proposer.toLowerCase() === address.toLowerCase()
      )
      .sort((a, b) => {
        const aTime = new Date(a.createdAt).getTime();
        const bTime = new Date(b.createdAt).getTime();
        return bTime - aTime;
      });
  }, [address, proposals]);

  const explorerUrl = address
    ? `${STELLAR_EXPLORER_BASE_URL}/${encodeURIComponent(address)}`
    : STELLAR_EXPLORER_BASE_URL;

  return (
    <main className="proposer-profile" aria-labelledby="proposer-profile-heading">
      <nav className="proposer-profile__nav" aria-label="Breadcrumb">
        <Link to="/proposals" className="proposer-profile__back-link">
          &larr; Back to proposals
        </Link>
      </nav>

      <header className="proposer-profile__header">
        <h1 id="proposer-profile-heading" className="proposer-profile__title">
          Proposer Profile
        </h1>

        {address ? (
          <div className="proposer-profile__address">
            <span className="proposer-profile__address-label">Address:</span>{' '}
            <code className="proposer-profile__address-value">{address}</code>{' '}
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="proposer-profile__explorer-link"
              aria-label={`View ${address} on Stellar explorer (opens in a new tab)`}
            >
              View on Stellar Explorer
            </a>
          </div>
        ) : (
          <p className="proposer-profile__address-missing" role="alert">
            No proposer address was provided.
          </p>
        )}
      </header>

      <section className="proposer-profile__proposals" aria-label="Proposals by this proposer">
        {loading && (
          <p className="proposer-profile__loading" role="status" aria-live="polite">
            Loading proposals…
          </p>
        )}

        {!loading && error && (
          <p className="proposer-profile__error" role="alert">
            Failed to load proposals. Please try again later.
          </p>
        )}

        {!loading && !error && proposerProposals.length === 0 && (
          <div className="proposer-profile__empty" role="status" aria-live="polite">
            <h2 className="proposer-profile__empty-title">No proposals found</h2>
            <p className="proposer-profile__empty-message">
              {address
                ? `This address has not submitted any proposals yet.`
                : 'No proposer address was provided.'}
            </p>
            <Link to="/proposals" className="proposer-profile__empty-link">
              Browse all proposals
            </Link>
          </div>
        )}

        {!loading && !error && proposerProposals.length > 0 && (
          <ul className="proposer-profile__list">
            {proposerProposals.map((proposal) => (
              <li key={proposal.id} className="proposer-profile__list-item">
                <ProposalCard proposal={proposal} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
};

export default ProposerProfile;