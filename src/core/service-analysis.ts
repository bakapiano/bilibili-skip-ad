import { MODEL } from "./constants.js";
import { exemptVideo } from "./asr-config.js";
import { gatewayConfig, gatewayNamespace } from "./gateway.js";
import { AppError, assert, publicRecord, safeError, sharedOrigin } from "./core.js";
import {
  findManualRecord,
  manualRecordKey,
  manualResult,
  recordTimestamp,
} from "./service-cache.js";
import type { AnalysisService } from "./service.js";
import type { AnyRecord, LabelsPayload, VideoContext } from "./types.js";

async function runModelWithRetry(
  svc: AnalysisService,
  context: VideoContext,
  automatic: boolean,
  abortController: AbortController,
  update: (patch: AnyRecord) => Promise<void>,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const settings = await svc.settings();
    if (exemptVideo(context.video, settings)) {
      return { exempt: true as const, settings };
    }
    const gateway = gatewayConfig(settings);
    assert(settings.consent, "CONSENT", "请先在设置中同意发送字幕给模型");
    assert(svc.hasModelAccess(settings, gateway), "KEY", "未配置 API Key，请在设置中填写后识别");
    assert(!automatic || settings.autoAnalyze, "CONSENT", "已关闭自动识别，可手动点击重新识别");
    if (gateway) {
      assert(
        await svc.gatewayPermission(gateway),
        "GATEWAY_PERMISSION",
        "需要授权浏览器访问该接口地址",
      );
    }
    const assertSettingsUnchanged = async () => {
      const latest = await svc.settings();
      const latestGateway = gatewayConfig(latest);
      assert(latest.consent, "CONSENT", "请先在设置中同意发送字幕给模型");
      assert(
        svc.hasModelAccess(latest, latestGateway),
        "KEY",
        "未配置 API Key，请在设置中填写后识别",
      );
      assert(!automatic || latest.autoAnalyze, "CONSENT", "已关闭自动识别，可手动点击重新识别");
      if (
        latest.apiKey !== settings.apiKey ||
        Boolean(latest.gatewayNoKey) !== Boolean(settings.gatewayNoKey) ||
        gatewayNamespace(latestGateway) !== gatewayNamespace(gateway)
      ) {
        throw new AppError("SETTINGS_CHANGED", "模型设置已更新，正在重试识别…");
      }
      return latest;
    };
    try {
      if (abortController.signal.aborted) {
        throw (
          abortController.signal.reason ||
          new AppError("CANCELLED", "已停止广告识别，可随时重新开始。")
        );
      }
      const analysis = await svc.withResource(
        "model",
        async () => {
          await update({ stage: "model", message: "正在识别广告片段…" });
          if (!svc.model.tracksRequests) {
            await svc.db.log({
              type: "api-call",
              route: context.video_key,
              model: gateway?.model || MODEL,
            });
          }
          return svc.model.analyze(context, settings.apiKey as string, {
            gateway,
            signal: abortController.signal,
            onGatewayRequest: async () => {
              await assertSettingsUnchanged();
              assert(
                await svc.gatewayPermission(gateway!),
                "GATEWAY_PERMISSION",
                "需要授权浏览器访问该接口地址",
              );
            },
            onRequest: async ({ name, repair }: { name: string; repair: boolean }) => {
              const latest = await assertSettingsUnchanged();
              assert(
                !exemptVideo(context.video, latest),
                "CONSENT",
                `视频短于 ${latest.shortVideoMinutes} 分钟，已按设置跳过识别`,
              );
              await update({
                stage: "model",
                message: `${name === "review" ? "正在复核疑似广告片段" : "正在识别广告片段"}${repair ? "（格式重试）" : ""}…`,
              });
              await svc.db.log({
                type: "api-call",
                route: context.video_key,
                model: gateway?.model || MODEL,
                stage: name,
                formatRepair: repair,
              });
            },
          });
        },
        abortController.signal,
      );
      return { exempt: false as const, analysis, gateway };
    } catch (error) {
      if ((error as { code?: string })?.code === "SETTINGS_CHANGED" && attempt === 0) {
        continue;
      }
      throw error;
    }
  }
  throw new AppError("INTERNAL", "分析重试次数已用尽。");
}

async function saveAndUploadResult(
  svc: AnalysisService,
  context: VideoContext,
  modelOutcome: { analysis: unknown; gateway: ReturnType<typeof gatewayConfig> },
  job: AnyRecord,
  update: (patch: AnyRecord) => Promise<void>,
) {
  const analysis = modelOutcome.analysis as {
    labels: LabelsPayload;
    usage?: unknown;
    elapsedMs?: number;
    analysis?: unknown;
  };
  await update({ stage: "validate", message: "正在保存识别结果…", usage: analysis.usage });
  const record = svc.makeRecord(context, analysis.labels, {
    ...analysis,
    gateway: modelOutcome.gateway,
  });
  const priorManual = (await svc.db.get(
    "records",
    manualRecordKey(svc.route.bind(svc), context.video),
  )) as AnyRecord | null | undefined;
  if (priorManual) {
    record.savedAt = Math.max(record.savedAt, recordTimestamp(priorManual) + 1);
  }
  await svc.db.put("records", record);
  await svc.db.log({
    type: "analysis-done",
    route: context.video_key,
    elapsedMs: analysis.elapsedMs,
    usage: analysis.usage,
  });
  let warning = context.asrUploadWarning || "";
  let uploadNotice = "";
  try {
    const latest = await svc.settings();
    if (!svc.localOnly && latest.sharedUpload && latest.autoUpload) {
      await update({ stage: "upload", message: "结果已保存，正在上传到共享缓存…" });
      const receipt = (await svc.upload(record.key, { automatic: true })) as {
        status?: string;
      } | null;
      if (receipt) {
        uploadNotice = receipt.status === "accepted" ? "，已上传共享缓存" : "，已提交共享审核";
      }
    }
  } catch (error) {
    warning = `结果已保存在本机，自动上传未完成：${safeError(error).message}`;
  }
  const doneSummary = record.segments.length
    ? `识别完成，共发现 ${record.segments.length} 段广告`
    : "识别完成，未发现广告";
  await update({
    status: "done",
    stage: "done",
    message: `${doneSummary}${svc.localOnly ? "" : uploadNotice}`,
  });
  return {
    ...svc.contextInfo(context),
    record: publicRecord(record),
    warning,
    notice: job.message,
    job,
    metrics: await svc.metrics(context),
  };
}

async function resolveCachedBeforeModel(
  svc: AnalysisService,
  input: unknown,
  force: boolean,
  job: AnyRecord,
  update: (patch: AnyRecord) => Promise<void>,
) {
  if (force) {
    return null;
  }
  const { manual, isLatest } = await findManualRecord(svc, input);
  if (!manual || !isLatest) {
    return null;
  }
  const local = await manualResult(svc, input, manual);
  await update({ status: "done", stage: "cached", message: "已使用缓存结果，未消耗额度" });
  return {
    ...svc.contextInfo(local.context),
    record: local.record,
    warning: local.warning,
    job,
    metrics: await svc.metrics(local.context),
  };
}

async function recordAnalysisError(
  svc: AnalysisService,
  route: string,
  error: unknown,
  update: (patch: AnyRecord) => Promise<void>,
) {
  const err = error as { code?: string; details?: { usage?: unknown; stages?: unknown[] } };
  const cancelled = err?.code === "CANCELLED";
  await update({
    status: cancelled ? "cancelled" : "error",
    stage: cancelled ? "cancelled" : "error",
    message: safeError(error).message,
    error: cancelled ? null : safeError(error),
    usage: err.details?.usage || null,
    ...(svc.twoTier ? { analysisStages: err.details?.stages || [] } : {}),
  });
  await svc.db.log({
    type: cancelled ? "analysis-cancelled" : "analysis-error",
    route,
    code: safeError(error).code,
    usage: err.details?.usage || null,
  });
}

async function finalizeExempt(
  svc: AnalysisService,
  context: VideoContext,
  shortVideoMinutes: unknown,
  job: AnyRecord,
  update: (patch: AnyRecord) => Promise<void>,
) {
  const notice = `视频短于 ${shortVideoMinutes} 分钟，已按设置跳过识别`;
  await update({ status: "done", stage: "exempt", message: notice });
  return { ...svc.contextInfo(context), exempt: true, record: null, notice, job };
}

export async function performAnalysis(
  svc: AnalysisService,
  input: unknown,
  { force = false, automatic = false }: { force?: boolean; automatic?: boolean } = {},
) {
  const route = svc.route(input);
  const job: AnyRecord = {
    route,
    id: crypto.randomUUID(),
    status: "running",
    startedAt: Date.now(),
    stage: "subtitle",
    message: "正在读取视频字幕…",
  };
  const update = async (patch: AnyRecord) => {
    Object.assign(job, patch, { updatedAt: Date.now() });
    await svc.db.put("jobs", { ...job });
    svc.notify(route, { job });
  };
  const abortController = new AbortController();
  svc.controllers.set(route, abortController);
  await update({});
  try {
    const manualHit = await resolveCachedBeforeModel(svc, input, force, job, update);
    if (manualHit) {
      return manualHit;
    }
    const context = await svc.load(input, true, true, automatic, false, {
      checkNoSubtitleShared: !force,
      signal: abortController.signal,
    });
    const afterLoad = await svc.settings();
    if (context.exempt || exemptVideo(context.video, afterLoad)) {
      return finalizeExempt(svc, context, afterLoad.shortVideoMinutes, job, update);
    }
    if (!force) {
      const existing = context.preloadedShared || (await svc.findRecord(context));
      if (existing.record) {
        await update({ status: "done", stage: "cached", message: "已使用缓存结果，未消耗额度" });
        return {
          ...svc.contextInfo(context),
          ...existing,
          job,
          metrics: await svc.metrics(context),
        };
      }
    }
    const modelOutcome = await runModelWithRetry(svc, context, automatic, abortController, update);
    if (modelOutcome.exempt) {
      return finalizeExempt(svc, context, modelOutcome.settings.shortVideoMinutes, job, update);
    }
    const finalSettings = await svc.settings();
    if (exemptVideo(context.video, finalSettings)) {
      return finalizeExempt(svc, context, finalSettings.shortVideoMinutes, job, update);
    }
    return await saveAndUploadResult(svc, context, modelOutcome, job, update);
  } catch (error) {
    await recordAnalysisError(svc, route, error, update);
    throw error;
  } finally {
    if (svc.controllers.get(route) === abortController) {
      svc.controllers.delete(route);
    }
  }
}

export async function uploadTranscriptRecord(svc: AnalysisService, context: VideoContext) {
  if (svc.localOnly) {
    return null;
  }
  const settings = await svc.settings();
  if (!settings.asrUpload) {
    return null;
  }
  const origin = sharedOrigin(settings.sharedBaseUrl);
  assert(origin, "SHARED_CONFIG", "请配置转写字幕接收服务域名。");
  const candidate = (await svc.shared!.transcript!(context)) as {
    id: string;
    [k: string]: unknown;
  };
  const entry = { ...candidate, id: `${origin}:transcript:${candidate.id}`, origin };
  const previous = (await svc.db.get("outbox", entry.id)) as
    { status?: string; receipt?: unknown } | undefined;
  if (previous?.status === "sent") {
    return previous.receipt;
  }
  await svc.db.put("outbox", entry);
  try {
    const receipt = await svc.shared!.uploadTranscript!(candidate, settings, async () => {
      const latest = await svc.settings();
      return Boolean(latest.asrUpload) && sharedOrigin(latest.sharedBaseUrl) === origin;
    });
    await svc.db.put("outbox", {
      ...entry,
      status: receipt ? "sent" : "cancelled",
      receipt,
      sentAt: receipt ? Date.now() : null,
    });
    return receipt;
  } catch (error) {
    await svc.db.put("outbox", { ...entry, status: "error", error: safeError(error) });
    throw error;
  }
}

export async function uploadSavedRecord(
  svc: AnalysisService,
  key: string,
  { automatic = false }: { automatic?: boolean } = {},
) {
  assert(!svc.localOnly, "LOCAL_ONLY", "当前模式的结果仅保存在本机，不支持上传");
  const settings = await svc.settings();
  if (automatic && (!settings.sharedUpload || !settings.autoUpload)) {
    return null;
  }
  assert(settings.sharedUpload, "SHARED_DISABLED", "请先在设置中开启共享上传");
  const origin = sharedOrigin(settings.sharedBaseUrl);
  assert(origin, "SHARED_CONFIG", "请先配置共享服务域名");
  const record = (await svc.db.get("records", key)) as AnyRecord | undefined;
  assert(record, "CACHE", "请先完成广告识别");
  assert(
    !record.localOnly && record.decisionMode !== "confirmed",
    "LOCAL_ONLY",
    "当前记录仅保存在本机或来自共享缓存，无需重复上传",
  );
  if (automatic && exemptVideo(record.video as { duration: number }, settings)) {
    return null;
  }
  const candidate = (await svc.shared!.candidate!(record)) as { id: string; [k: string]: unknown };
  const entry = {
    ...candidate,
    id: `${origin}:${candidate.id}`,
    origin,
    idempotencyKey: candidate.id,
  };
  const previous = (await svc.db.get("outbox", entry.id)) as
    { status?: string; receipt?: unknown } | undefined;
  if (previous?.status === "sent") {
    return previous.receipt;
  }
  await svc.db.put("outbox", entry);
  try {
    const receipt = await svc.shared!.upload!(candidate, settings);
    await svc.db.put("outbox", { ...entry, status: "sent", receipt, sentAt: Date.now() });
    return receipt;
  } catch (error) {
    await svc.db.put("outbox", { ...entry, status: "error", error: safeError(error) });
    throw error;
  }
}
