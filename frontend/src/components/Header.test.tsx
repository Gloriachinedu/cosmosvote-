import { render, screen, fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Header } from './Header';
import { useWalletStore } from '../store/walletStore';

describe('Header', () => {
  const defaultProps = {
    walletAddress: null,
    tokenBalance: null,
    decimals: 7,
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    theme: 'dark' as const,
    onToggleTheme: vi.fn(),
  };

  beforeEach(() => {
    useWalletStore.setState({ hasDraft: false });
  });

  it('renders the brand and title', () => {
    render(<Header {...defaultProps} />);
    expect(screen.getByText(/CosmosVote/i)).toBeInTheDocument();
  });

  it('shows Connect Wallet button when not connected', () => {
    render(<Header {...defaultProps} />);
    const connectButtons = screen.getAllByText(/Connect Wallet/i);
    expect(connectButtons.length).toBeGreaterThan(0);
  });

  it('shows wallet address and disconnect button when connected', () => {
    render(<Header
      {...defaultProps}
      walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
      tokenBalance={1000000n}
    />);
    expect(screen.getByText(/Disconnect/i)).toBeInTheDocument();
  });

  describe('Token balance display (Issue #546)', () => {
    it('renders the formatted balance with token symbol when tokenBalance is provided', () => {
      render(<Header
        {...defaultProps}
        walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
        tokenBalance={10000000n}
      />);
      expect(screen.getAllByText(/1\.00 CVT/i).length).toBeGreaterThan(0);
    });

    it('renders a loading skeleton when balanceLoading is true', () => {
      render(<Header
        {...defaultProps}
        walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
        tokenBalance={null}
        balanceLoading
      />);
      expect(screen.getAllByTestId(/balance-skeleton/i).length).toBeGreaterThan(0);
    });

    it('renders the balance in both desktop and mobile wallet sections', () => {
      render(<Header
        {...defaultProps}
        walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
        tokenBalance={10000000n}
      />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      fireEvent.click(hamburger);
      expect(screen.getAllByText(/1\.00 CVT/i).length).toBeGreaterThanOrEqual(2);
    });

    it('does not render a balance when tokenBalance is null and not loading', () => {
      render(<Header
        {...defaultProps}
        walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
        tokenBalance={null}
      />);
      expect(screen.queryByText(/CVT/i)).not.toBeInTheDocument();
    });
  });

  it('calls onConnect when connect button is clicked', () => {
    const onConnect = vi.fn();
    render(<Header {...defaultProps} onConnect={onConnect} />);
    const connectButton = screen.getAllByText(/Connect Wallet/i)[0];
    fireEvent.click(connectButton);
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it('calls onDisconnect when disconnect button is clicked', () => {
    const onDisconnect = vi.fn();
    render(<Header
      {...defaultProps}
      walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
      onDisconnect={onDisconnect}
    />);
    const disconnectButton = screen.getAllByText(/Disconnect/i)[0];
    fireEvent.click(disconnectButton);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('toggles theme when theme button is clicked', () => {
    const onToggleTheme = vi.fn();
    render(<Header {...defaultProps} onToggleTheme={onToggleTheme} />);
    const themeButton = screen.getByLabelText(/Switch to light mode/i);
    fireEvent.click(themeButton);
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });

  describe('Disconnect confirmation (Issue #545)', () => {
    const connectedProps = {
      ...defaultProps,
      walletAddress: 'GABC1234567890ABCDEF1234567890ABCDEF',
      tokenBalance: 1000000n,
    };

    it('disconnects immediately with no modal when there is no draft', () => {
      useWalletStore.setState({ hasDraft: false });
      const onDisconnect = vi.fn();
      render(<Header {...connectedProps} onDisconnect={onDisconnect} />);

      fireEvent.click(screen.getAllByText(/Disconnect/i)[0]);

      expect(onDisconnect).toHaveBeenCalledTimes(1);
      expect(
        screen.queryByText(/Disconnecting will discard your unsaved draft/i)
      ).not.toBeInTheDocument();
    });

    it('shows confirmation modal and defers disconnect when a draft exists', () => {
      useWalletStore.setState({ hasDraft: true });
      const onDisconnect = vi.fn();
      render(<Header {...connectedProps} onDisconnect={onDisconnect} />);

      fireEvent.click(screen.getAllByText(/Disconnect/i)[0]);

      expect(
        screen.getByText(/Disconnecting will discard your unsaved draft/i)
      ).toBeInTheDocument();
      expect(onDisconnect).not.toHaveBeenCalled();
    });

    it('calls onDisconnect when the confirmation modal is confirmed', () => {
      useWalletStore.setState({ hasDraft: true });
      const onDisconnect = vi.fn();
      render(<Header {...connectedProps} onDisconnect={onDisconnect} />);

      fireEvent.click(screen.getAllByText(/Disconnect/i)[0]);
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));

      expect(onDisconnect).toHaveBeenCalledTimes(1);
    });

    it('cancels the modal on Escape without disconnecting', () => {
      useWalletStore.setState({ hasDraft: true });
      const onDisconnect = vi.fn();
      render(<Header {...connectedProps} onDisconnect={onDisconnect} />);

      fireEvent.click(screen.getAllByText(/Disconnect/i)[0]);
      expect(
        screen.getByText(/Disconnecting will discard your unsaved draft/i)
      ).toBeInTheDocument();

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(
        screen.queryByText(/Disconnecting will discard your unsaved draft/i)
      ).not.toBeInTheDocument();
      expect(onDisconnect).not.toHaveBeenCalled();
    });
  });

  describe('Mobile menu (Issue #135)', () => {
    it('renders hamburger button with proper ARIA attributes', () => {
      render(<Header {...defaultProps} />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      expect(hamburger).toBeInTheDocument();
      expect(hamburger).toHaveAttribute('aria-expanded', 'false');
      expect(hamburger).toHaveAttribute('aria-controls', 'mobile-menu');
    });

    it('opens mobile menu when hamburger is clicked', () => {
      render(<Header {...defaultProps} />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      
      fireEvent.click(hamburger);
      
      expect(hamburger).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByLabelText(/Close menu/i)).toBeInTheDocument();
      
      const mobileMenu = screen.getByRole('navigation', { name: /Mobile navigation/i });
      expect(mobileMenu).toBeInTheDocument();
    });

    it('closes mobile menu when hamburger is clicked again', () => {
      render(<Header {...defaultProps} />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      
      // Open
      fireEvent.click(hamburger);
      expect(hamburger).toHaveAttribute('aria-expanded', 'true');
      
      // Close
      const closeButton = screen.getByLabelText(/Close menu/i);
      fireEvent.click(closeButton);
      expect(closeButton).toHaveAttribute('aria-expanded', 'false');
    });

    it('closes menu when Escape key is pressed', () => {
      render(<Header {...defaultProps} />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      
      // Open menu
      fireEvent.click(hamburger);
      expect(hamburger).toHaveAttribute('aria-expanded', 'true');
      
      // Press Escape
      fireEvent.keyDown(document, { key: 'Escape' });
      
      // Menu should be closed
      const closedButton = screen.getByLabelText(/Open menu/i);
      expect(closedButton).toHaveAttribute('aria-expanded', 'false');
    });

    it('renders all navigation links in mobile menu', () => {
      render(<Header {...defaultProps} />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      
      fireEvent.click(hamburger);
      
      // Check that navigation links are present
      expect(screen.getByText('Proposals')).toBeInTheDocument();
      expect(screen.getByText('Dashboard')).toBeInTheDocument();
      expect(screen.getByText('Docs')).toBeInTheDocument();
    });

    it('renders wallet controls in mobile menu when connected', () => {
      render(<Header
        {...defaultProps}
        walletAddress="GABC1234567890ABCDEF1234567890ABCDEF"
        tokenBalance={1000000n}
      />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      
      fireEvent.click(hamburger);
      
      // Wallet info should be in mobile menu
      const disconnectButtons = screen.getAllByText(/Disconnect/i);
      expect(disconnectButtons.length).toBeGreaterThan(0);
    });

    it('is keyboard accessible', () => {
      render(<Header {...defaultProps} />);
      const hamburger = screen.getByLabelText(/Open menu/i);
      
      // Should be focusable and activatable with Enter
      hamburger.focus();
      expect(document.activeElement).toBe(hamburger);
      
      fireEvent.keyDown(hamburger, { key: 'Enter' });
      // Menu behavior would be tested in integration/E2E tests
    });
  });

  describe('RPC connection status (Issue #588)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      mockedCheckRpcReachability.mockReset();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows connected status dot when checkRpcReachability resolves', async () => {
      mockedCheckRpcReachability.mockResolvedValue(true);

      render(<Header {...defaultProps} />);

      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByLabelText(/RPC connected/i)).toBeInTheDocument();
      expect(
        screen.queryByText('RPC connection lost. Data may be stale.')
      ).not.toBeInTheDocument();
    });

    it('shows disconnected status dot when checkRpcReachability rejects', async () => {
      mockedCheckRpcReachability.mockRejectedValue(new Error('unreachable'));

      render(<Header {...defaultProps} />);

      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByLabelText(/RPC disconnected/i)).toBeInTheDocument();
    });

    it('shows the stale data banner when disconnected', async () => {
      mockedCheckRpcReachability.mockRejectedValue(new Error('unreachable'));

      render(<Header {...defaultProps} />);

      await act(async () => {
        await Promise.resolve();
      });

      expect(
        screen.getByText('RPC connection lost. Data may be stale.')
      ).toBeInTheDocument();
    });

    it('hides the banner when the dismiss button is clicked', async () => {
      mockedCheckRpcReachability.mockRejectedValue(new Error('unreachable'));

      render(<Header {...defaultProps} />);

      await act(async () => {
        await Promise.resolve();
      });

      const banner = screen.getByText('RPC connection lost. Data may be stale.');
      expect(banner).toBeInTheDocument();

      const dismissButton = screen.getByRole('button', { name: /dismiss/i });
      fireEvent.click(dismissButton);

      expect(
        screen.queryByText('RPC connection lost. Data may be stale.')
      ).not.toBeInTheDocument();
    });

    it('re-shows the banner after a new disconnect transition', async () => {
      mockedCheckRpcReachability.mockRejectedValue(new Error('unreachable'));

      render(<Header {...defaultProps} />);

      await act(async () => {
        await Promise.resolve();
      });

      const dismissButton = screen.getByRole('button', { name: /dismiss/i });
      fireEvent.click(dismissButton);
      expect(
        screen.queryByText('RPC connection lost. Data may be stale.')
      ).not.toBeInTheDocument();

      // Reconnect on the next poll
      mockedCheckRpcReachability.mockResolvedValue(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.getByLabelText(/RPC connected/i)).toBeInTheDocument();

      // Disconnect again on the following poll
      mockedCheckRpcReachability.mockRejectedValue(new Error('unreachable'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      expect(
        screen.getByText('RPC connection lost. Data may be stale.')
      ).toBeInTheDocument();
    });

    it('polls checkRpcReachability every 30 seconds', async () => {
      mockedCheckRpcReachability.mockResolvedValue(true);

      render(<Header {...defaultProps} />);

      await act(async () => {
        await Promise.resolve();
      });

      const initialCalls = mockedCheckRpcReachability.mock.calls.length;
      expect(initialCalls).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      expect(mockedCheckRpcReachability.mock.calls.length).toBeGreaterThan(
        initialCalls
      );
    });
  });
});
