/**
 * Tests for the error tracking module.
 * Mocks @sentry/node to avoid real network calls.
 */

import * as Sentry from '@sentry/node';
import { captureError, initErrorTracking } from '../src/errorTracking';

jest.mock('@sentry/node', () => ({
  init: jest.fn(),
  captureException: jest.fn(),
  withScope: jest.fn((cb: (scope: unknown) => void) =>
    cb({ setExtras: jest.fn(), setTag: jest.fn(), setContext: jest.fn() })
  ),
  configureScope: jest.fn((cb: (scope: unknown) => void) =>
    cb({ setExtras: jest.fn(), setTag: jest.fn(), setContext: jest.fn() })
  ),
  close: jest.fn().mockResolvedValue(undefined),
}));

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  delete process.env.SENTRY_DSN;
});
afterEach(() => jest.restoreAllMocks());

describe('initErrorTracking', () => {
  it('skips Sentry init when SENTRY_DSN is not set', () => {
    initErrorTracking();
    expect(Sentry.init).not.toHaveBeenCalled();
  });

  it('calls Sentry.init when SENTRY_DSN is set', () => {
    process.env.SENTRY_DSN = 'https://key@sentry.io/123';
    initErrorTracking();
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({ dsn: 'https://key@sentry.io/123' })
    );
  });

  it('initializes Sentry with environment, release and Node version context', () => {
    process.env.SENTRY_DSN = 'https://key@sentry.io/123';
    process.env.NODE_ENV = 'production';
    initErrorTracking();
    const options = (Sentry.init as jest.Mock).mock.calls[0][0];
    expect(options.environment).toBe('production');
    expect(options.release).toBeDefined();
    expect(options.initialScope).toEqual(
      expect.objectContaining({
        tags: expect.objectContaining({ nodeVersion: process.version }),
      })
    );
  });

  it('maps NODE_ENV=test/development to staging environment', () => {
    process.env.SENTRY_DSN = 'https://key@sentry.io/123';
    process.env.NODE_ENV = 'test';
    initErrorTracking();
    const options = (Sentry.init as jest.Mock).mock.calls[0][0];
    expect(options.environment).toBe('staging');
  });

  it('provides a beforeSend hook that scrubs sensitive fields', () => {
    process.env.SENTRY_DSN = 'https://key@sentry.io/123';
    initErrorTracking();
    const options = (Sentry.init as jest.Mock).mock.calls[0][0];
    expect(typeof options.beforeSend).toBe('function');

    const event = {
      extra: {
        authorization: 'Bearer abc',
        token: 'secret-token',
        apiKey: 'api-key-value',
        password: 'hunter2',
        safe: 'keep-me',
      },
      request: {
        headers: {
          authorization: 'Bearer abc',
          cookie: 'session=xyz',
          'x-api-key': 'api-key-value',
          'user-agent': 'jest',
        },
      },
    };
    const scrubbed = options.beforeSend(event);
    expect(scrubbed.extra.authorization).toBeUndefined();
    expect(scrubbed.extra.token).toBeUndefined();
    expect(scrubbed.extra.apiKey).toBeUndefined();
    expect(scrubbed.extra.password).toBeUndefined();
    expect(scrubbed.extra.safe).toBe('keep-me');
    expect(scrubbed.request.headers.authorization).toBeUndefined();
    expect(scrubbed.request.headers.cookie).toBeUndefined();
    expect(scrubbed.request.headers['x-api-key']).toBeUndefined();
    expect(scrubbed.request.headers['user-agent']).toBe('jest');
  });
});

describe('captureError', () => {
  it('calls Sentry.captureException with an Error', () => {
    const err = new Error('test error');
    captureError(err);
    expect(Sentry.captureException).toHaveBeenCalledWith(err);
  });

  it('wraps non-Error values in an Error', () => {
    captureError('string error');
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.any(Error)
    );
  });

  it('uses withScope when context is provided', () => {
    captureError(new Error('ctx error'), { foo: 'bar' });
    expect(Sentry.withScope).toHaveBeenCalled();
  });

  it('attaches request context (request ID and route) via scope', () => {
    const setExtras = jest.fn();
    const setTag = jest.fn();
    const setContext = jest.fn();
    (Sentry.withScope as jest.Mock).mockImplementationOnce(
      (cb: (scope: unknown) => void) =>
        cb({ setExtras, setTag, setContext })
    );
    const err = new Error('request error');
    captureError(err, {
      requestId: 'req-123',
      route: '/api/items',
      method: 'GET',
    });
    expect(setTag).toHaveBeenCalledWith('requestId', 'req-123');
    expect(setTag).toHaveBeenCalledWith('route', '/api/items');
    expect(setContext).toHaveBeenCalledWith(
      'request',
      expect.objectContaining({
        requestId: 'req-123',
        route: '/api/items',
        method: 'GET',
      })
    );
    expect(Sentry.captureException).toHaveBeenCalledWith(err);
  });

  it('scrubs sensitive keys from captureError context before attaching', () => {
    const setExtras = jest.fn();
    (Sentry.withScope as jest.Mock).mockImplementationOnce(
      (cb: (scope: unknown) => void) =>
        cb({ setExtras, setTag: jest.fn(), setContext: jest.fn() })
    );
    captureError(new Error('sensitive'), {
      authorization: 'Bearer abc',
      token: 'secret-token',
      safe: 'ok',
    });
    expect(setExtras).toHaveBeenCalledWith(
      expect.not.objectContaining({ authorization: expect.anything() })
    );
    expect(setExtras).toHaveBeenCalledWith(
      expect.objectContaining({ safe: 'ok' })
    );
  });
});
