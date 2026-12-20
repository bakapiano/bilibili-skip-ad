import type { JSX } from "preact";
import { CACHE_PAGE_SIZES } from "../hooks/useCacheRecords";
import type { CacheRecordsHook } from "../hooks/useCacheRecords";

export interface CacheSectionProps {
  hidden: boolean;
  isDrawer: boolean;
  cache: CacheRecordsHook;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

function CacheRecordsList({
  cache,
  setNoticeState,
}: {
  cache: CacheRecordsHook;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}): JSX.Element {
  const { cacheData, visibleRecords, cachePageSize, clampedPage, totalPages } = cache;

  return (
    <>
      <div class="bs-input-row" style={{ justifyContent: "space-between", padding: "10px 0 4px" }}>
        <span class="bs-row-desc">按视频、分 P 与字幕自动核对并复用</span>
        <button
          id="refresh-cache"
          type="button"
          class="bs-btn bs-btn-sm"
          onClick={(e) => {
            if (e.isTrusted) {
              void cache.refreshCache().catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                setNoticeState({ text: msg, error: true });
              });
            }
          }}
        >
          刷新列表
        </button>
      </div>
      <div id="cache-list">
        {!visibleRecords.length ? (
          <p class="bs-row-desc" style={{ padding: "14px 0", textAlign: "center" }}>
            暂无本地缓存记录
          </p>
        ) : null}
        {visibleRecords.map((record) => (
          <article key={record.key} class="bs-cache-row">
            <div class="bs-cache-info">
              <a
                href={`https://www.bilibili.com/video/${record.video.bvid}/?p=${record.video.page}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {record.video.title}
              </a>
              <div class="bs-cache-meta">
                {record.video.bvid} P{record.video.page} {record.segments.length} 段广告{" "}
                {record.model}
              </div>
            </div>
            <button
              type="button"
              class="bs-btn bs-btn-sm"
              onClick={(e) => void cache.handleDeleteRecord(record.key, e)}
            >
              删除
            </button>
          </article>
        ))}
      </div>
      <div class="bs-pagination" aria-label="缓存列表分页">
        <label for="cache-page-size">每页</label>
        <select
          id="cache-page-size"
          class="bs-input"
          value={String(cachePageSize)}
          onChange={(e) => {
            const size = Number(e.currentTarget.value);
            const valid = (CACHE_PAGE_SIZES as readonly number[]).includes(size);
            cache.setCachePageSize(valid ? size : 10);
            cache.setCachePage(1);
          }}
        >
          {CACHE_PAGE_SIZES.map((size) => (
            <option key={size} value={String(size)}>
              {size} 条
            </option>
          ))}
        </select>
        <button
          id="cache-page-prev"
          type="button"
          class="bs-btn bs-btn-sm"
          disabled={clampedPage <= 1}
          onClick={(e) => {
            if (e.isTrusted) {
              cache.setCachePage((p) => Math.max(1, p - 1));
            }
          }}
        >
          上一页
        </button>
        <span id="cache-page-status" role="status">
          第 {totalPages ? clampedPage : 0} / {totalPages} 页 共 {cacheData.records.length} 条
        </span>
        <button
          id="cache-page-next"
          type="button"
          class="bs-btn bs-btn-sm"
          disabled={clampedPage >= totalPages}
          onClick={(e) => {
            if (e.isTrusted) {
              cache.setCachePage((p) => Math.min(totalPages || 1, p + 1));
            }
          }}
        >
          下一页
        </button>
      </div>
    </>
  );
}

export function CacheSection({
  hidden,
  isDrawer,
  cache,
  setNoticeState,
}: CacheSectionProps): JSX.Element {
  const { cacheData } = cache;

  return (
    <section id="cache-section" hidden={hidden}>
      <div id="stats" class="bs-stats-grid">
        <div class="bs-stat">
          <strong>{cacheData.stats.records ?? 0}</strong>
          <span>本地标记</span>
        </div>
        <div class="bs-stat">
          <strong>{cacheData.stats.cacheHits ?? 0}</strong>
          <span>缓存命中</span>
        </div>
        <div class="bs-stat">
          <strong>{cacheData.stats.apiCalls ?? 0}</strong>
          <span>模型请求</span>
        </div>
        <div class="bs-stat">
          <strong>{cacheData.stats.pendingUploads ?? 0}</strong>
          <span>待上传</span>
        </div>
      </div>

      {isDrawer ? (
        <p id="cache-stats" class="bs-row-desc" style={{ padding: "8px 0" }}>
          本地已存 {cacheData.stats.records ?? 0} 条标记，待提交{" "}
          {cacheData.stats.pendingUploads ?? 0} 条
        </p>
      ) : (
        <CacheRecordsList cache={cache} setNoticeState={setNoticeState} />
      )}

      <div class="bs-input-row bs-input-row-wrap" style={{ paddingTop: "10px", gap: "8px" }}>
        {!isDrawer ? (
          <button id="export-cache" type="button" class="bs-btn" onClick={cache.handleExportCache}>
            导出记录 JSON
          </button>
        ) : null}
        <button
          id="export-diagnostics"
          type="button"
          class="bs-btn"
          onClick={(e) => void cache.handleExportDiagnostics(e)}
        >
          导出诊断日志
        </button>
        <button
          id="clear-cache"
          type="button"
          class="bs-btn bs-btn-danger"
          onClick={(e) => void cache.handleClearCache(e)}
        >
          清空本地缓存
        </button>
      </div>
      <div class="bs-row-desc" style={{ paddingTop: "6px" }}>
        仅保存在本机，绝不自动上传，不含密钥与个人隐私
      </div>
    </section>
  );
}
