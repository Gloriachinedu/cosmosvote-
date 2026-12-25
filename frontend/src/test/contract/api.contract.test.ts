import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Zod schemas describing the contract between frontend/src/api.ts and the
// backend / Soroban RPC responses. Any field rename, removal or type change
// on the backend side will fail these tests before deployment.
// ---------------------------------------------------------------------------

const ProposalSchema = z.object({
  id: z.union([z.number(), z.string()]),
  title: z.string(),
  description: z.string(),
  proposer: z.string(),
  status: z.string(),
  createdAt: z.union([z.number(), z.string()]),
  endTime: z.union([z.number(), z.string()]).optional(),
  votesFor: z.union([z.number(), z.string()]).optional(),
  votesAgainst: z.union([z.number(), z.string()]).optional(),
  quorum: z.union([z.number(), z.string()]).optional(),
});

const VoteRecordSchema = z.object({
  proposalId: z.union([z.number(), z.string()]),
  voter: z.string(),
  support: z.union([z.boolean(), z.number(), z.string()]),
  weight: z.union([z.number(), z.string()]).optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
});

const TreasuryInfoSchema = z.object({
  balance: z.union([z.number(), z.string()]),
  token: z.string().optional(),
  symbol: z.string().optional(),
  decimals: z.union([z.number(), z.string()]).optional(),
});

const ProposalCommentSchema = z.object({
  id: z.union([z.number(), z.string()]),
  proposalId: z.union([z.number(), z.string()]),
  author: z.string(),
  content: z.string(),
  createdAt: z.union([z.number(), z.string()]),
});

const ProposalCountSchema = z.union([z.number(), z.string()]);
const HasVotedSchema = z.union([z.boolean(), z.string(), z.number()]);
const TokenBalanceSchema = z.union([z.number(), z.string()]);
const DelegatedWeightSchema = z.union([z.number(), z.string()]);

// ---------------------------------------------------------------------------
// Mocked SorobanRpc / backend responses. These mirror the payloads the
// backend and Soroban RPC actually return so that api.ts parsing logic is
// validated against realistic shapes.
// ---------------------------------------------------------------------------

const mockProposalCountResponse = { result: 42 };

const mockProposalResponse = {
  id: 1,
  title: 'Increase Treasury Allocation',
  description: 'Allocate more funds to community grants.',
  proposer: 'GABC1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  status: 'Active',
  createdAt: 1700000000,
  endTime: 1700086400,
  votesFor: 120,
  votesAgainst: 30,
  quorum: 100,
};

const mockAllProposalsResponse = [
  mockProposalResponse,
  {
    id: 2,
    title: 'Reduce Quorum',
    description: 'Lower quorum threshold to 50.',
    proposer: 'GDEF1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    status: 'Passed',
    createdAt: 1700100000,
    endTime: 1700186400,
    votesFor: 200,
    votesAgainst: 10,
    quorum: 50,
  },
];

const mockHasVotedResponse = { result: true };

const mockVoteRecordResponse = {
  proposalId: 1,
  voter: 'GABC1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  support: true,
  weight: 100,
  timestamp: 1700010000,
};

const mockTokenBalanceResponse = { result: '1000000000' };

const mockDelegatedWeightResponse = { result: '250' };

const mockTreasuryInfoResponse = {
  balance: '5000000000',
  token: 'GTOKEN1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  symbol: 'GOV',
  decimals: 7,
};

const mockCommentsResponse = [
  {
    id: 1,
    proposalId: 1,
    author: 'GABC1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    content: 'Great proposal!',
    createdAt: 1700020000,
  },
];

// ---------------------------------------------------------------------------
// Mock the SorobanRpc / backend module used by api.ts. The mock returns the
// payloads above so that api.ts can be exercised end-to-end.
// ---------------------------------------------------------------------------

const mockRpcCall = vi.fn();

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  return {
    ...actual,
    SorobanRpc: {
      ...actual.SorobanRpc,
      Server: vi.fn().mockImplementation(() => ({
        simulateTransaction: mockRpcCall,
        getAccount: mockRpcCall,
        getContractData: mockRpcCall,
      })),
    },
  };
});

// ---------------------------------------------------------------------------
// Import the module under test after mocks are registered.
// ---------------------------------------------------------------------------

import * as api from '../../api';

describe('api.ts contract tests', () => {
  beforeEach(() => {
    mockRpcCall.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('fetchProposalCount', () => {
    it('returns a value matching ProposalCountSchema', async () => {
      mockRpcCall.mockResolvedValue(mockProposalCountResponse);

      const result = await api.fetchProposalCount();

      expect(() => ProposalCountSchema.parse(result)).not.toThrow();
      expect(Number(result)).toBe(42);
    });

    it('fails when the backend returns a non-numeric payload', async () => {
      mockRpcCall.mockResolvedValue({ result: { unexpected: true } });

      const result = await api.fetchProposalCount();

      expect(() => ProposalCountSchema.parse(result)).toThrow();
    });
  });

  describe('fetchProposal', () => {
    it('returns a Proposal matching ProposalSchema', async () => {
      mockRpcCall.mockResolvedValue(mockProposalResponse);

      const result = await api.fetchProposal(1);

      expect(() => ProposalSchema.parse(result)).not.toThrow();
      expect(result.title).toBe('Increase Treasury Allocation');
      expect(result.proposer).toBe(mockProposalResponse.proposer);
    });

    it('fails when a required field is missing', async () => {
      const { title: _title, ...missingTitle } = mockProposalResponse;
      mockRpcCall.mockResolvedValue(missingTitle);

      const result = await api.fetchProposal(1);

      expect(() => ProposalSchema.parse(result)).toThrow();
    });

    it('fails when a field is renamed', async () => {
      const { proposer: _proposer, ...rest } = mockProposalResponse;
      mockRpcCall.mockResolvedValue({ ...rest, creator: mockProposalResponse.proposer });

      const result = await api.fetchProposal(1);

      expect(() => ProposalSchema.parse(result)).toThrow();
    });

    it('fails when a field has the wrong type', async () => {
      mockRpcCall.mockResolvedValue({ ...mockProposalResponse, title: 12345 });

      const result = await api.fetchProposal(1);

      expect(() => ProposalSchema.parse(result)).toThrow();
    });
  });

  describe('fetchAllProposals', () => {
    it('returns an array of Proposals matching ProposalSchema', async () => {
      mockRpcCall.mockResolvedValue(mockAllProposalsResponse);

      const result = await api.fetchAllProposals();

      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(2);
      result.forEach((proposal) => {
        expect(() => ProposalSchema.parse(proposal)).not.toThrow();
      });
    });

    it('fails when any proposal in the list is malformed', async () => {
      mockRpcCall.mockResolvedValue([
        mockProposalResponse,
        { ...mockProposalResponse, status: null },
      ]);

      const result = await api.fetchAllProposals();

      expect(() => {
        result.forEach((proposal) => ProposalSchema.parse(proposal));
      }).toThrow();
    });
  });

  describe('fetchHasVoted', () => {
    it('returns a value matching HasVotedSchema', async () => {
      mockRpcCall.mockResolvedValue(mockHasVotedResponse);

      const result = await api.fetchHasVoted(1, mockProposalResponse.proposer);

      expect(() => HasVotedSchema.parse(result)).not.toThrow();
      expect(Boolean(result)).toBe(true);
    });

    it('fails when the backend returns an object instead of a scalar', async () => {
      mockRpcCall.mockResolvedValue({ result: { voted: true } });

      const result = await api.fetchHasVoted(1, mockProposalResponse.proposer);

      expect(() => HasVotedSchema.parse(result)).toThrow();
    });
  });

  describe('fetchVoteRecord', () => {
    it('returns a VoteRecord matching VoteRecordSchema', async () => {
      mockRpcCall.mockResolvedValue(mockVoteRecordResponse);

      const result = await api.fetchVoteRecord(1, mockProposalResponse.proposer);

      expect(() => VoteRecordSchema.parse(result)).not.toThrow();
      expect(result.voter).toBe(mockVoteRecordResponse.voter);
    });

    it('fails when a required field is missing', async () => {
      const { voter: _voter, ...missingVoter } = mockVoteRecordResponse;
      mockRpcCall.mockResolvedValue(missingVoter);

      const result = await api.fetchVoteRecord(1, mockProposalResponse.proposer);

      expect(() => VoteRecordSchema.parse(result)).toThrow();
    });

    it('fails when a field has the wrong type', async () => {
      mockRpcCall.mockResolvedValue({ ...mockVoteRecordResponse, voter: 42 });

      const result = await api.fetchVoteRecord(1, mockProposalResponse.proposer);

      expect(() => VoteRecordSchema.parse(result)).toThrow();
    });
  });

  describe('fetchTokenBalance', () => {
    it('returns a value matching TokenBalanceSchema', async () => {
      mockRpcCall.mockResolvedValue(mockTokenBalanceResponse);

      const result = await api.fetchTokenBalance(mockProposalResponse.proposer);

      expect(() => TokenBalanceSchema.parse(result)).not.toThrow();
      expect(String(result)).toBe('1000000000');
    });

    it('fails when the backend returns a non-numeric payload', async () => {
      mockRpcCall.mockResolvedValue({ result: { balance: '1000' } });

      const result = await api.fetchTokenBalance(mockProposalResponse.proposer);

      expect(() => TokenBalanceSchema.parse(result)).toThrow();
    });
  });

  describe('fetchDelegatedWeight', () => {
    it('returns a value matching DelegatedWeightSchema', async () => {
      mockRpcCall.mockResolvedValue(mockDelegatedWeightResponse);

      const result = await api.fetchDelegatedWeight(mockProposalResponse.proposer);

      expect(() => DelegatedWeightSchema.parse(result)).not.toThrow();
      expect(String(result)).toBe('250');
    });

    it('fails when the backend returns a non-numeric payload', async () => {
      mockRpcCall.mockResolvedValue({ result: { weight: '250' } });

      const result = await api.fetchDelegatedWeight(mockProposalResponse.proposer);

      expect(() => DelegatedWeightSchema.parse(result)).toThrow();
    });
  });

  describe('fetchTreasuryInfo', () => {
    it('returns TreasuryInfo matching TreasuryInfoSchema', async () => {
      mockRpcCall.mockResolvedValue(mockTreasuryInfoResponse);

      const result = await api.fetchTreasuryInfo();

      expect(() => TreasuryInfoSchema.parse(result)).not.toThrow();
      expect(result.balance).toBe('5000000000');
    });

    it('fails when the balance field is missing', async () => {
      const { balance: _balance, ...missingBalance } = mockTreasuryInfoResponse;
      mockRpcCall.mockResolvedValue(missingBalance);

      const result = await api.fetchTreasuryInfo();

      expect(() => TreasuryInfoSchema.parse(result)).toThrow();
    });
  });

  describe('fetchProposalComments', () => {
    it('returns comments matching ProposalCommentSchema', async () => {
      mockRpcCall.mockResolvedValue(mockCommentsResponse);

      const result = await api.fetchProposalComments(1);

      expect(Array.isArray(result)).toBe(true);
      result.forEach((comment) => {
        expect(() => ProposalCommentSchema.parse(comment)).not.toThrow();
      });
    });

    it('fails when a comment field is renamed', async () => {
      const { content: _content, ...rest } = mockCommentsResponse[0];
      mockRpcCall.mockResolvedValue([{ ...rest, body: mockCommentsResponse[0].content }]);

      const result = await api.fetchProposalComments(1);

      expect(() => {
        result.forEach((comment) => ProposalCommentSchema.parse(comment));
      }).toThrow();
    });
  });

  describe('exported helpers', () => {
    it('exports all expected api.ts functions', () => {
      const expected = [
        'fetchProposalCount',
        'fetchProposal',
        'fetchAllProposals',
        'fetchHasVoted',
        'fetchVoteRecord',
        'fetchTokenBalance',
        'fetchDelegatedWeight',
      ];

      expected.forEach((fn) => {
        expect(typeof (api as Record<string, unknown>)[fn]).toBe('function');
      });
    });
  });
});