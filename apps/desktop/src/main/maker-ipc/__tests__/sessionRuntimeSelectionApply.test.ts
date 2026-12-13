import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_CATALOG, type Catalog, type CatalogModel } from '@cindy/model-providers';
import type { Effort } from '@cindy/maker-core';
import {
  getActiveCatalog, getActiveCatalogWithCodexModels, setActiveCatalog, setDiscoveredCodexModels,
} from '../../maker-host/active-catalog.js';
import { projectSubscriptionPoolCatalog } from '../../maker-host/subscriptionPoolCatalog.js';
import { createSessionContextBudget } from '../../maker-host/sessionContextBudgetCore.js';
import { createModelContextProviderResolver } from '../../maker-host/modelContextProvider.js';
import { clearSessionProvider, setSessionProvider } from '../../maker-host/session-provider-store.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../../localDb/client/current.js';
import { createPendingAgentSwitchRegistry } from '../sessionAgentSwitchHandler.js';
import { createSharedTaskSettingGuard } from '../sharedTaskSetting.js';
import { clearSessionRuntimeControlState } from '../sessionRuntimeControl.js';
import { createHandleSetModel, type SessionRuntimeSelectionPorts } from '../sessionRuntimeSelectionApply.js';

const limits = vi.hoisted(() => ({ target: 272_000 as number | null }));
vi.mock('../../maker-host/model-context-limit-store.js', () => ({
  readModelContextLimit: (_agent: string, _provider: string, model: string) =>
    model === 'chatgpt/gpt-pool-window-fixture' ? limits.target : null,
  readModelContextLimits: () => ({}),
}));

const target = 'chatgpt/gpt-pool-window-fixture';
const current = 'chatgpt/gpt-current-window-fixture';

afterEach(() => {
  clearCurrentDbClient();
  clearSessionProvider('pi-pool-window');
  clearSessionRuntimeControlState('pi-pool-window');
  setDiscoveredCodexModels([]);
  setActiveCatalog(BUNDLED_CATALOG);
  limits.target = 272_000;
});

function pooledCatalog(): Catalog {
  const catalog = structuredClone(BUNDLED_CATALOG);
  const openai = catalog.providers.find(provider => provider.id === 'openai')!;
  openai.models.pi = [{ id: current, name: 'Current', contextWindow: 250_000,
    contextWindowVerified: true, efforts: [], defaultEffort: null, piApi: 'openai-responses' }];
  setDiscoveredCodexModels([]);
  setActiveCatalog(catalog, { authorityCatalog: catalog });
  const models: CatalogModel[] = [{ id: target.slice('chatgpt/'.length), name: 'Pool target',
    contextWindow: 500_000, contextWindowVerified: false, efforts: [], defaultEffort: null,
    discoveredMetadata: { contextWindow: 500_000 } }];
  return projectSubscriptionPoolCatalog(getActiveCatalog(), {
    readPool: () => null,
    codexAccountState: () => ({ authenticated: true }),
    readSubscriptionPoolCodexModels: () => models,
    getActiveCatalogWithCodexModels,
    readSubscriptionPoolClaudeModels: () => null,
    getActiveCatalogWithClaudeModels: () => { throw new Error('unexpected Claude projection'); },
    readMergedProviderAccount: () => undefined,
    accountProviderId: () => 'openai',
    readProviderBoundAccountIds: () => new Set(),
  }, true);
}

async function selectPoolModel(
  action: 'hot' | 'rebuild',
  origin: 'owner' | 'local' = 'owner',
  options: { cold?: boolean; finalWindow?: number } = {},
) {
  const catalog = pooledCatalog();
  const id = 'pi-pool-window';
  const row = { id, status: 'active', agentKind: 'pi', sdkSessionId: 'native-history',
    model: current, providerId: 'openai', contextTokens: 147_988,
    contextWindow: 250_000, fastMode: false, effort: '', remoteHostId: null };
  const setModel = vi.fn(async (model: string) => { live.model = model; });
  const live = {
    id, agentKind: 'pi', model: current, isTurnRunning: () => false,
    getUsageSnapshot: () => ({ contextTokens: row.contextTokens,
      contextWindow: live.model === target ? options.finalWindow ?? 272_000 : 250_000 }),
    previewModelSwitch: vi.fn(async () => ({ action, targetContextWindow: 272_000,
      windowVerified: false, reason: 'Pi must load the changed native compaction settings' })),
    setModel, setEffort: vi.fn(), setFastMode: vi.fn(),
  };
  let active = options.cold ? undefined : live;
  const rehydrate = vi.fn(async () => { active = live; });
  const prepareModelWindowSwitch = vi.fn(async () => 'not-needed' as const);
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const budget = createSessionContextBudget({
    resolveContextProviderId: createModelContextProviderResolver({
      readGatewayKey: () => null, hasClaudeNativeLogin: () => false, hasCodexOAuthLogin: () => true,
    }),
    readSessionContextWindowBudget: () => null,
    logger: log,
  });
  const resolveWindow = vi.fn(budget.resolveConfiguredContextWindow);
  const closeSession = vi.fn();
  const select = createHandleSetModel(() => ({
    maker: { getSession: () => active, getSessionMeta: async () => row, closeSession },
    agentSwitchPending: createPendingAgentSwitchRegistry(), agentSwitchDeps: {}, log,
    assertReviewSettingsUnlocked: vi.fn(), assertModelRouteUsable: vi.fn(),
    captureSharedTaskSettingGuard: () => createSharedTaskSettingGuard(undefined, id, { admitted: false }),
    getSessionDbAgentKind: () => 'pi', isSessionInTurn: () => false,
    getCodexProxyAuthInjectionState: () => null,
    readStoredSessionContextWindowBudget: async () => null,
    resolveConfiguredContextWindow: resolveWindow,
    getDesktopProviderService: () => ({ listProviders: async () => catalog.providers }),
    localModelWindowSwitchErrorCode: (code: string) => code,
    clearPendingCredentialSwitchForSession: vi.fn(), wakeSessionInputAfterCredentialSwitch: vi.fn(),
    getPendingCredentialSwitchTarget: vi.fn(), recordSessionContextSnapshot: vi.fn(async () => {}),
    rehydrateColdPiRuntimeForWindowVerification: rehydrate,
    contextOverflowRolloverHolder: { prepareModelWindowSwitch },
    persistSessionFields: async (_id: string, patch: object) => { Object.assign(row, patch); },
    updateScheduledPreference: vi.fn(async () => {}), broadcastSessionPatched: vi.fn(),
    broadcastSessionRuntimeProjection: vi.fn(async () => {}),
    reconcileBotModelRoute: { acceptTaskChoice: vi.fn(async () => {}) },
  } as unknown as SessionRuntimeSelectionPorts));
  setCurrentDbClient({ drizzle: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }) } } as never, 'fixture-owner');
  setSessionProvider(id, 'openai');
  return { catalog, row, live, log, resolveWindow, closeSession, rehydrate, prepareModelWindowSwitch,
    apply: () => select(id, target, 'openai', undefined, undefined,
      { source: 'user', applyingUserSelectionOnSend: true,
        ...(origin === 'owner' ? { deviceLinkModelSelectionOrigin: origin } : {}) }) };
}

describe('Pi account-pool model window selection', () => {
  it('uses the account-pool row and its override before reporting a rebuild refusal', async () => {
    const fixture = await selectPoolModel('rebuild');
    expect(getActiveCatalog().providers.find(provider => provider.id === 'openai')!.models.pi?.some(model => model.id === target)).toBe(false);
    expect(fixture.catalog.providers.find(provider => provider.id === 'openai')!.models.pi?.some(model => model.id === target)).toBe(true);
    await expect(fixture.apply()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('pi-preview-rebuild') });
    expect(fixture.log.warn).toHaveBeenCalledWith(expect.stringContaining('model window gate refused'),
      expect.objectContaining({ targetContextWindow: 272_000, category: 'pi-preview-rebuild' }));
    expect(fixture.live.setModel).not.toHaveBeenCalled();
    expect(fixture.closeSession).not.toHaveBeenCalled();
    expect(fixture.row.sdkSessionId).toBe('native-history');
  });

  it.each(['owner', 'local'] as const)('retains history on a hot switch through the %s entry', async origin => {
    const fixture = await selectPoolModel('hot', origin);
    await expect(fixture.apply()).resolves.toMatchObject({ deferred: false });
    expect(fixture.live.setModel).toHaveBeenCalled();
    const targetResults = fixture.resolveWindow.mock.calls.flatMap(([, agent, , model], index) =>
      agent === 'pi' && model === target ? [fixture.resolveWindow.mock.results[index]!.value] : []);
    expect(targetResults.length).toBeGreaterThan(0);
    for (const window of targetResults) {
      expect(window).toBe(272_000);
    }
    expect(fixture.row.sdkSessionId).toBe('native-history');
    expect(fixture.closeSession).not.toHaveBeenCalled();
  });

  it('uses the pool model window before rehydrating a cold Pi session', async () => {
    const fixture = await selectPoolModel('hot', 'owner', { cold: true });
    await expect(fixture.apply()).resolves.toMatchObject({ deferred: false });
    expect(fixture.rehydrate).toHaveBeenCalledOnce();
    expect(fixture.resolveWindow.mock.results[0]!.value).toBe(272_000);
    expect(fixture.live.model).toBe(target);
    expect(fixture.row.sdkSessionId).toBe('native-history');
  });

  it('uses the pool catalog when protecting a smaller final runtime window', async () => {
    const fixture = await selectPoolModel('hot', 'owner', { finalWindow: 200_000 });
    await expect(fixture.apply()).resolves.toMatchObject({ deferred: false });
    expect(fixture.prepareModelWindowSwitch).toHaveBeenCalledWith('pi-pool-window',
      expect.objectContaining({ contextWindow: 200_000, verifiedHandoffWindow: 200_000 }));
    expect(fixture.row.sdkSessionId).toBe('native-history');
  });

  it('does not borrow another connection\'s model row to verify the target window', async () => {
    const fixture = await selectPoolModel('rebuild');
    const openai = fixture.catalog.providers.find(provider => provider.id === 'openai')!;
    fixture.catalog.providers.push({ ...openai, id: 'other-account', models: { pi: openai.models.pi } });
    openai.models = { ...openai.models, pi: openai.models.pi!.filter(model => model.id !== target) };
    await expect(fixture.apply()).rejects.toMatchObject({ code: 'MODEL_WINDOW_TARGET_CONTEXT_UNKNOWN' });
    expect(fixture.live.setModel).not.toHaveBeenCalled();
    expect(fixture.closeSession).not.toHaveBeenCalled();
  });

  it('still rejects a pool model without a verified window or explicit model limit', async () => {
    const fixture = await selectPoolModel('rebuild');
    const model = fixture.catalog.providers.find(provider => provider.id === 'openai')!.models.pi!
      .find(model => model.id === target)!;
    model.contextWindowVerified = false;
    limits.target = null;
    await expect(fixture.apply()).rejects.toMatchObject({ code: 'MODEL_WINDOW_TARGET_CONTEXT_UNKNOWN' });
    expect(fixture.live.setModel).not.toHaveBeenCalled();
    expect(fixture.closeSession).not.toHaveBeenCalled();
  });
});

const deadlockFixture = (config: {
  rowEffort: string;
  targetEfforts: Effort[];
  errorStateHolding?: boolean;
}) => {
  const id = 'pi-usage-limit-deadlock';
  const row = { id, status: 'active', agentKind: 'pi', sdkSessionId: 'native-history',
    model: 'deadlock-current', providerId: 'openai', contextTokens: 100_000,
    contextWindow: 128_000, fastMode: false, effort: config.rowEffort, remoteHostId: null,
    lastTurnEndedAt: 1_797_000_000_000, scheduledModelBaseline: null, agentDeviceId: null };
  const catalog = structuredClone(BUNDLED_CATALOG);
  const openai = catalog.providers.find(provider => provider.id === 'openai')!;
  (openai as { connected?: boolean }).connected = true;
  openai.models.pi = [
    { id: 'deadlock-current', name: 'Current', contextWindow: 128_000,
      contextWindowVerified: true, efforts: [], defaultEffort: null, piApi: 'openai-responses' },
    { id: 'deadlock-target', name: 'Target', contextWindow: 128_000,
      contextWindowVerified: true, efforts: config.targetEfforts, defaultEffort: config.targetEfforts[0] ?? null,
      piApi: 'openai-responses' },
  ];
  setActiveCatalog(catalog, { authorityCatalog: catalog });
  const live = {
    id, agentKind: 'pi', model: 'deadlock-current', isTurnRunning: () => false,
    getUsageSnapshot: () => ({ contextTokens: row.contextTokens, contextWindow: row.contextWindow }),
    previewModelSwitch: vi.fn(async () => ({ action: 'hot' as const, targetContextWindow: 128_000,
      windowVerified: false, reason: 'deadlock fixture' })),
    setModel: vi.fn(async (model: string) => { live.model = model; }),
    setEffort: vi.fn(), setFastMode: vi.fn(),
  };
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const coordinatorState = { errorHolding: config.errorStateHolding ?? false };
  const releaseErrorHold = vi.fn(() => coordinatorState.errorHolding);
  const select = createHandleSetModel(() => ({
    maker: { getSession: () => live, getSessionMeta: async () => row, closeSession: vi.fn() },
    agentSwitchPending: createPendingAgentSwitchRegistry(), agentSwitchDeps: {}, log,
    assertReviewSettingsUnlocked: vi.fn(), assertModelRouteUsable: vi.fn(),
    captureSharedTaskSettingGuard: () => createSharedTaskSettingGuard(undefined, id, { admitted: false }),
    getSessionDbAgentKind: () => 'pi', isSessionInTurn: () => false,
    getCodexProxyAuthInjectionState: () => null,
    readStoredSessionContextWindowBudget: async () => null,
    resolveConfiguredContextWindow: () => 128_000,
    getDesktopProviderService: () => ({ listProviders: async () => catalog.providers }),
    localModelWindowSwitchErrorCode: (code: string) => code,
    clearPendingCredentialSwitchForSession: vi.fn(), wakeSessionInputAfterCredentialSwitch: vi.fn(),
    getPendingCredentialSwitchTarget: vi.fn(), recordSessionContextSnapshot: vi.fn(async () => {}),
    rehydrateColdPiRuntimeForWindowVerification: vi.fn(async () => {}),
    contextOverflowRolloverHolder: { prepareModelWindowSwitch: vi.fn(async () => 'not-needed' as const) },
    persistSessionFields: async (_id: string, patch: object) => { Object.assign(row, patch); },
    updateScheduledPreference: vi.fn(async () => {}), broadcastSessionPatched: vi.fn(),
    broadcastSessionRuntimeProjection: vi.fn(async () => {}),
    reconcileBotModelRoute: { acceptTaskChoice: vi.fn(async () => {}) },
    agentInputCoordinatorHolder: { refreshQueuedRoute: vi.fn(), captureErrorHoldRelease: () => coordinatorState.errorHolding ? releaseErrorHold : undefined },
  } as unknown as SessionRuntimeSelectionPorts));
  setCurrentDbClient({ drizzle: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }) } } as never, 'fixture-owner');
  setSessionProvider(id, 'openai');
  return { row, live, log, releaseErrorHold, coordinatorState,
    apply: (selection?: { effort: unknown; fastMode?: boolean },
      options: { source?: 'user'; applyingUserSelectionOnSend?: boolean } = {}) =>
      select(id, 'deadlock-target', 'openai', undefined, selection,
        { source: options.source ?? 'user', applyingUserSelectionOnSend: options.applyingUserSelectionOnSend ?? true }) };
};

describe('429 usage-limit deadlock regressions (setModel)', () => {
  afterEach(() => {
    clearCurrentDbClient();
    clearSessionProvider('pi-usage-limit-deadlock');
    clearSessionRuntimeControlState('pi-usage-limit-deadlock');
    setDiscoveredCodexModels([]);
    setActiveCatalog(BUNDLED_CATALOG);
  });

  it('attaches a route to a pi session whose effort is empty instead of rejecting the selection', async () => {
    const fixture = deadlockFixture({ rowEffort: '', targetEfforts: [] });
    await expect(fixture.apply({ effort: '', fastMode: false }))
      .resolves.toMatchObject({ deferred: false });
    expect(fixture.live.setModel).toHaveBeenCalledWith('deadlock-target', expect.objectContaining({ providerId: 'openai' }));
  });

  it('normalizes a stored high effort to null when the target model has no thinking levels', async () => {
    const fixture = deadlockFixture({ rowEffort: 'high', targetEfforts: [] });
    await expect(fixture.apply({ effort: 'high', fastMode: false }))
      .resolves.toMatchObject({ deferred: false });
    expect(fixture.live.setModel).toHaveBeenCalledWith('deadlock-target', expect.objectContaining({ providerId: 'openai' }));
    expect(fixture.row.effort).toBe('');
  });

  it('keeps rejecting an unavailable explicit level on a model with thinking levels', async () => {
    const fixture = deadlockFixture({ rowEffort: 'high', targetEfforts: ['medium'] });
    await expect(fixture.apply({ effort: 'high', fastMode: false })).rejects.toThrow(/unavailable/);
    expect(fixture.live.setModel).not.toHaveBeenCalled();
  });

  it('applies a user model switch immediately while the error state holds the queue', async () => {
    const fixture = deadlockFixture({ rowEffort: 'high', targetEfforts: ['high'], errorStateHolding: true });
    const result = await fixture.apply({ effort: 'high', fastMode: false },
      { applyingUserSelectionOnSend: false });
    expect(result).toMatchObject({ deferred: false });
    expect(fixture.live.setModel).toHaveBeenCalledWith('deadlock-target', expect.objectContaining({ providerId: 'openai' }));
    expect(fixture.releaseErrorHold).toHaveBeenCalledOnce();
    expect(fixture.live.setModel).toHaveBeenCalledBefore(fixture.releaseErrorHold);
  });

  it('does not drain the old route when switching fails', async () => {
    const fixture = deadlockFixture({ rowEffort: 'high', targetEfforts: ['high'], errorStateHolding: true });
    fixture.live.setModel.mockRejectedValueOnce(new Error('switch refused'));
    await expect(fixture.apply({ effort: 'high', fastMode: false },
      { applyingUserSelectionOnSend: false })).rejects.toThrow();
    expect(fixture.releaseErrorHold).not.toHaveBeenCalled();
  });

  it('keeps the next send boundary while the live session is running', async () => {
    const fixture = deadlockFixture({ rowEffort: 'high', targetEfforts: ['high'], errorStateHolding: true });
    fixture.live.isTurnRunning = () => true;
    await expect(fixture.apply({ effort: 'high', fastMode: false },
      { applyingUserSelectionOnSend: false })).resolves.toMatchObject({ deferred: true, pendingUntilSend: true });
    expect(fixture.releaseErrorHold).not.toHaveBeenCalled();
  });

  it('still stages the switch for the next send outside an error state', async () => {
    const fixture = deadlockFixture({ rowEffort: 'high', targetEfforts: ['high'] });
    const result = await fixture.apply({ effort: 'high', fastMode: false },
      { applyingUserSelectionOnSend: false });
    expect(result).toMatchObject({ deferred: true, pendingUntilSend: true });
    expect(fixture.live.setModel).not.toHaveBeenCalled();
  });
});
