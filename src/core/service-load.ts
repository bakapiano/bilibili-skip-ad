import { ASR_VERSION, exemptVideo } from "./asr-config.js";
import { asrApiConfig, type AsrApiConfig } from "./asr-api.js";
import { audioTrack } from "./audio.js";
import { AppError, assert, hash, identity, normalize, safeError } from "./core.js";
import type { AnalysisService } from "./service.js";
import type { AnyRecord, RawCueItem, VideoContext } from "./types.js";

function asrRequiredNotice(
  isApiAsr: boolean,
  asrApi: AsrApiConfig | null,
  settings: AnyRecord,
  readyForModel: boolean,
  localOnly: boolean,
): string {
  if (isApiAsr) {
    const asrApiReady = Boolean(asrApi && asrApi.model && (asrApi.noKey || settings.asrApiKey));
    if (!asrApiReady) {
      return "当前视频无字幕，请在设置中完成 API 语音转写接口与模型配置";
    }
    if (localOnly && !readyForModel) {
      return "当前视频无字幕，配置模型 API Key 后可通过 API 语音转写识别";
    }
    if (!readyForModel) {
      return settings.sharedRead
        ? "当前视频无字幕，可通过 API 语音转写后查询共享缓存"
        : "当前视频无字幕，开启共享缓存或配置模型 API Key 后可通过 API 语音转写识别";
    }
    return "当前视频无字幕，可通过 API 语音转写识别";
  }
  if (localOnly && !readyForModel) {
    return "当前视频无字幕，配置 API Key 后可本地转写识别";
  }
  if (!readyForModel) {
    return settings.sharedRead
      ? "当前视频无字幕，可本地转写后查询共享缓存（首次需下载约 239MB 模型）"
      : "当前视频无字幕，开启共享缓存或配置 API Key 后可本地转写识别";
  }
  return "当前视频无字幕，可本地语音转写识别（首次需下载约 239MB 模型）";
}

interface NoSubOptions {
  settings: AnyRecord;
  isApiAsr: boolean;
  asrApi: AsrApiConfig | null;
  asrTag: string;
  asrSourceTag: string;
  allowAsr: boolean;
  automatic: boolean;
  cacheOnly: boolean;
  checkNoSubtitleShared: boolean;
  preferShared: boolean;
  signal: AbortSignal | null;
  progress: (stage: string, message: string) => void;
}

async function tryCachedOrSharedNoSub(
  svc: AnalysisService,
  video: VideoContext["video"],
  opts: NoSubOptions,
): Promise<VideoContext | null> {
  if (opts.settings.asrEnabled && svc.asr && (!opts.isApiAsr || Boolean(opts.asrApi?.model))) {
    const key = await hash({ video, asr: opts.asrTag });
    const saved = (await svc.db.get("transcripts", key)) as
      { context: { cues: RawCueItem[]; transcript_sha256: string } } | undefined;
    if (saved) {
      const context = await normalize(video, saved.context.cues, opts.asrSourceTag);
      assert(
        context.transcript_sha256 === saved.context.transcript_sha256,
        "ASR_CACHE",
        "语音转写缓存校验失败，请重试",
      );
      return context;
    }
  }
  if (opts.checkNoSubtitleShared && !opts.cacheOnly) {
    const noSub = svc.noSubtitleContext(video);
    try {
      const found = await svc.findRecord(noSub, true, opts.preferShared);
      if (found.record) {
        return { ...noSub, preloadedShared: found };
      }
    } catch {
      // Best-effort BSBSB lookup must not block local ASR or mask NO_SUBTITLE.
    }
  }
  return null;
}

async function assertAsrPermissions(svc: AnalysisService, opts: NoSubOptions) {
  const { settings, isApiAsr, asrApi, automatic, cacheOnly } = opts;
  if (cacheOnly) {
    assert(settings.sharedRead, "SHARED_DISABLED", "请先在设置中开启共享缓存查询");
  } else {
    assert(
      settings.consent && svc.hasModelAccess(settings),
      "CONSENT",
      "请先配置 API Key 并同意发送字幕给模型",
    );
  }
  assert(!automatic || settings.autoAnalyze, "CONSENT", "已关闭自动识别，可手动点击重新识别");
  if (isApiAsr) {
    assert(asrApi && asrApi.model, "SETTINGS", "请先在设置中配置 API 语音转写接口地址和模型。");
    assert(
      asrApi.noKey || settings.asrApiKey,
      "KEY",
      "请先在设置中填写语音转写 API Key，或开启免 Key 模式。",
    );
    assert(
      await svc.gatewayPermission(asrApi),
      "GATEWAY_PERMISSION",
      "需要授权浏览器访问语音转写接口地址",
    );
  }
}

async function handleNoSubtitleFallback(
  svc: AnalysisService,
  metadata: { video: VideoContext["video"] },
  error: unknown,
  opts: NoSubOptions,
): Promise<VideoContext> {
  const preloaded = await tryCachedOrSharedNoSub(svc, metadata.video, opts);
  if (preloaded) {
    return preloaded;
  }
  if (!opts.settings.asrEnabled || !svc.asr) {
    throw error;
  }
  if (!opts.isApiAsr) {
    await svc.asr.ensureAvailable?.();
  }
  if (!opts.allowAsr) {
    const readyForModel = svc.hasModelAccess(opts.settings) && Boolean(opts.settings.consent);
    return {
      video: metadata.video,
      cues: [],
      asrRequired: true,
      source: "",
      video_key: `${metadata.video.bvid}:p${metadata.video.page}:${metadata.video.cid}`,
      transcript_sha256: "",
      notice: asrRequiredNotice(
        opts.isApiAsr,
        opts.asrApi,
        opts.settings,
        readyForModel,
        svc.localOnly,
      ),
    };
  }
  await assertAsrPermissions(svc, opts);
  const result = (await svc.withResource(
    "asr",
    async () => {
      opts.progress("audio", "正在获取音轨…");
      const track = await audioTrack(metadata.video, svc.bili.fetcher);
      const args: unknown[] = [
        metadata.video,
        track,
        opts.settings.asrConcurrency as number,
        (text: string) => opts.progress("asr", text),
        opts.settings.asrModelSource as string,
      ];
      if (opts.isApiAsr) {
        args.push({
          config: opts.asrApi,
          apiKey: (opts.settings.asrApiKey as string) || "",
          signal: opts.signal,
        });
      }
      return svc.asr!.transcribe(...args);
    },
    opts.signal,
  )) as { cues: RawCueItem[]; metrics?: unknown };
  const key = await hash({ video: metadata.video, asr: opts.asrTag });
  const context = await normalize(metadata.video, result.cues, opts.asrSourceTag);
  await svc.db.put("transcripts", {
    key,
    context,
    createdAt: Date.now(),
    asrVersion: opts.asrTag,
    metrics: result.metrics,
  });
  if (!opts.isApiAsr) {
    try {
      const receipt = await svc.uploadTranscript(context);
      if (receipt) {
        opts.progress("asr-upload", "转写字幕已上传，用于后续准确度评估。");
      }
    } catch (uploadError) {
      context.asrUploadWarning = `转写字幕已保存在本机，上传暂未完成：${safeError(uploadError).message}`;
      await svc.db.log({
        type: "transcript-upload-error",
        route: context.video_key,
        code: safeError(uploadError).code,
      });
    }
  }
  return context;
}

function joinWithSignal<T>(existing: Promise<T>, signal: AbortSignal | null): Promise<T> {
  if (!signal) {
    return existing;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(
        signal.reason instanceof AppError
          ? signal.reason
          : new AppError("CANCELLED", "已停止广告识别，可随时重新开始。"),
      );
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    existing.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export interface LoadContextParams {
  reuse?: boolean;
  allowAsr?: boolean;
  automatic?: boolean;
  cacheOnly?: boolean;
  checkNoSubtitleShared?: boolean;
  preferShared?: boolean;
  signal?: AbortSignal | null;
}

function buildLoadPolicy(settings: AnyRecord) {
  const isApiAsr = settings.asrProvider === "api";
  const asrApi = isApiAsr ? asrApiConfig(settings) : null;
  const asrTag =
    isApiAsr && asrApi?.model ? `api-asr:${asrApi.protocol}:${asrApi.model}` : ASR_VERSION;
  const asrSourceTag = isApiAsr ? asrTag : `local-asr:${ASR_VERSION}`;
  const policy = JSON.stringify([
    settings.asrEnabled,
    settings.asrProvider || "local",
    settings.asrApiUrl || "",
    settings.asrApiProtocol || "openai_audio",
    settings.asrApiModel || "",
    Boolean(settings.asrApiNoKey),
    settings.shortVideoExempt,
    settings.shortVideoMinutes,
  ]);
  return { isApiAsr, asrApi, asrTag, asrSourceTag, policy };
}

function canReuseCachedContext(
  cached: { context: VideoContext; fetchedAt: number; policy: string } | undefined,
  reuse: boolean,
  policy: string,
): cached is { context: VideoContext; fetchedAt: number; policy: string } {
  return Boolean(
    reuse &&
    cached &&
    cached.policy === policy &&
    !cached.context.asrRequired &&
    !cached.context.preloadedShared &&
    Date.now() - cached.fetchedAt < 60000,
  );
}

export async function loadContext(
  svc: AnalysisService,
  input: unknown,
  params: LoadContextParams = {},
): Promise<VideoContext> {
  const {
    reuse = false,
    allowAsr = false,
    automatic = false,
    cacheOnly = false,
    checkNoSubtitleShared = false,
    preferShared = false,
    signal = null,
  } = params;
  const route = svc.route(input);
  const settings = await svc.settings();
  const { isApiAsr, asrApi, asrTag, asrSourceTag, policy } = buildLoadPolicy(settings);
  const cached = svc.contexts.get(route);
  if (canReuseCachedContext(cached, reuse, policy)) {
    return cached.context;
  }
  const taskKey = `${route}:${allowAsr}:${cacheOnly}:${checkNoSubtitleShared}:${preferShared}:${policy}`;
  if (svc.loading.has(taskKey)) {
    return joinWithSignal(svc.loading.get(taskKey)!, signal);
  }
  const progress = (stage: string, message: string) => svc.notify(route, { stage, message });
  const promise = (async () => {
    const metadata = svc.bili.metadata ? await svc.bili.metadata(input, signal) : null;
    if (metadata && exemptVideo(metadata.video, settings)) {
      return {
        video: metadata.video,
        exempt: true,
        cues: [],
        source: "",
        video_key: `${metadata.video.bvid}:p${metadata.video.page}:${metadata.video.cid}`,
        transcript_sha256: "",
        notice: `视频短于 ${settings.shortVideoMinutes} 分钟，已按设置跳过识别`,
      };
    }
    try {
      return await svc.bili.load(identity(input), progress, metadata, signal);
    } catch (error) {
      if ((error as { code?: string })?.code !== "NO_SUBTITLE" || !metadata) {
        throw error;
      }
      return handleNoSubtitleFallback(svc, metadata, error, {
        settings,
        isApiAsr,
        asrApi,
        asrTag,
        asrSourceTag,
        allowAsr,
        automatic,
        cacheOnly,
        checkNoSubtitleShared,
        preferShared,
        signal,
        progress,
      });
    }
  })()
    .then(async (context) => {
      if (!context.preloadedShared) {
        svc.contexts.set(route, { context, fetchedAt: Date.now(), policy });
        await svc.db.put("contexts", { route, context, fetchedAt: Date.now() });
      }
      return context;
    })
    .finally(() => {
      svc.loading.delete(taskKey);
    });
  svc.loading.set(taskKey, promise);
  return promise;
}
