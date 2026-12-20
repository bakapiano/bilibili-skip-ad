// Serialize writes while allowing controls to remain responsive. Save only changed fields.
export function createAutoSave<TPatch, TResult>({
  save,
  status = () => {},
}: {
  save: (patch: TPatch) => Promise<TResult>;
  status?: (message: string, isError?: boolean) => void;
}) {
  let tail: Promise<unknown> = Promise.resolve();
  let revision = 0;
  return (patch: TPatch, committed: (result: TResult) => void = () => {}) => {
    const current = ++revision;
    status("正在保存…");
    const task = tail.then(() => save(patch));
    tail = task.catch(() => {});
    return task.then(
      (result) => {
        committed(result);
        if (current === revision) {
          status("已自动保存");
        }
        return result;
      },
      (error: { message?: string }) => {
        if (current === revision) {
          status(error.message || "保存未完成，请重试。", true);
        }
        throw error;
      },
    );
  };
}
