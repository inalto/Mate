import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../pdf/importBooks", () => ({
  importPdfAsBook: vi.fn(),
  folderResolver: vi.fn(),
}));

import { folderResolver, importPdfAsBook } from "../../pdf/importBooks";
import type { Page } from "../../model/types";
import { usePdfBatchStore, type PdfJob } from "../pdfBatch";

const job = (name: string, dirs: string[] = []): PdfJob => ({ path: `/x/${name}.pdf`, name, dirs });
const page = { id: "p" } as Page;

/** A promise settled from outside. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

const resolver = vi.fn(async (dirs: string[]) => (dirs.length ? dirs.join("/") : undefined));

beforeEach(() => {
  vi.clearAllMocks();
  usePdfBatchStore.getState().reset();
  vi.mocked(folderResolver).mockReturnValue(resolver);
  // By default a job asks for its folder, as a successful import does.
  vi.mocked(importPdfAsBook).mockImplementation(async (_path, opts) => {
    await opts?.folder?.();
    return page;
  });
});

describe("pdf batch", () => {
  it("imports_in_order_one_at_a_time", async () => {
    const gates = [deferred<Page>(), deferred<Page>(), deferred<Page>()];
    let n = 0;
    vi.mocked(importPdfAsBook).mockImplementation(() => gates[n++].promise);
    const run = usePdfBatchStore.getState().start([job("a"), job("b"), job("c")], null);
    await tick();
    expect(importPdfAsBook).toHaveBeenCalledTimes(1);
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, stage: "running", total: 3, done: 0, current: "a" });
    gates[0].resolve(page);
    await tick();
    expect(importPdfAsBook).toHaveBeenCalledTimes(2);
    expect(usePdfBatchStore.getState()).toMatchObject({ done: 1, current: "b" });
    gates[1].resolve(page);
    gates[2].resolve(page);
    await run;
    expect(vi.mocked(importPdfAsBook).mock.calls.map((c) => c[0])).toEqual(["/x/a.pdf", "/x/b.pdf", "/x/c.pdf"]);
    expect(usePdfBatchStore.getState()).toMatchObject({ stage: "done", done: 3, created: 3, failures: [], notStarted: 0 });
  });

  it("a_failure_is_listed_and_the_rest_continue", async () => {
    vi.mocked(importPdfAsBook)
      .mockResolvedValueOnce(page)
      .mockRejectedValueOnce(new Error("PDF is larger than 50 MiB."))
      .mockResolvedValueOnce(page);
    await usePdfBatchStore.getState().start([job("a"), job("b"), job("c")], null);
    expect(usePdfBatchStore.getState()).toMatchObject({
      stage: "done",
      created: 2,
      failures: [{ name: "b", reason: "PDF is larger than 50 MiB." }],
    });
  });

  it("cancel_stops_after_the_current_file", async () => {
    const first = deferred<Page>();
    vi.mocked(importPdfAsBook).mockImplementationOnce(() => first.promise);
    const run = usePdfBatchStore.getState().start([job("a"), job("b"), job("c"), job("d")], null);
    await tick();
    usePdfBatchStore.getState().cancel();
    expect(usePdfBatchStore.getState().cancelling).toBe(true);
    first.resolve(page);
    await run;
    expect(importPdfAsBook).toHaveBeenCalledTimes(1);
    expect(usePdfBatchStore.getState()).toMatchObject({ stage: "done", created: 1, notStarted: 3, cancelling: false });
  });

  it("a_start_while_running_is_queued_and_begins_after_close", async () => {
    const first = deferred<Page>();
    vi.mocked(importPdfAsBook).mockImplementationOnce(() => first.promise);
    const run = usePdfBatchStore.getState().start([job("a")], null);
    await tick();
    await usePdfBatchStore.getState().start([job("z"), job("y")], null);
    expect(usePdfBatchStore.getState().total).toBe(1);
    usePdfBatchStore.getState().close(); // ignored while running
    expect(usePdfBatchStore.getState().open).toBe(true);
    first.resolve(page);
    await run;
    expect(importPdfAsBook).toHaveBeenCalledTimes(1);
    // the dialog is still open with its report: nothing began yet
    expect(usePdfBatchStore.getState()).toMatchObject({ stage: "done", total: 1 });
    usePdfBatchStore.getState().close();
    await tick();
    expect(importPdfAsBook).toHaveBeenCalledTimes(3);
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, stage: "done", total: 2, created: 2 });
    usePdfBatchStore.getState().close();
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("queued_requests_for_one_folder_merge_and_others_follow", async () => {
    await usePdfBatchStore.getState().start([job("a")], null);
    await usePdfBatchStore.getState().start([job("b")], null);
    await usePdfBatchStore.getState().start([job("c")], null);
    await usePdfBatchStore.getState().start([job("d")], "f1");
    usePdfBatchStore.getState().close();
    await tick();
    expect(usePdfBatchStore.getState()).toMatchObject({ total: 2, created: 2 });
    expect(folderResolver).toHaveBeenLastCalledWith(null);
    usePdfBatchStore.getState().close();
    await tick();
    expect(usePdfBatchStore.getState()).toMatchObject({ total: 1, created: 1 });
    expect(folderResolver).toHaveBeenLastCalledWith("f1");
  });

  it("reset_clears_the_queue", async () => {
    await usePdfBatchStore.getState().start([job("a")], null);
    await usePdfBatchStore.getState().start([job("b")], null);
    usePdfBatchStore.getState().reset();
    usePdfBatchStore.getState().close();
    await tick();
    expect(importPdfAsBook).toHaveBeenCalledTimes(1);
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("empty_job_list_reports_an_empty_folder", async () => {
    await usePdfBatchStore.getState().start([], null);
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, stage: "done", emptyFolder: true, created: 0 });
    expect(importPdfAsBook).not.toHaveBeenCalled();
  });

  it("each_book_goes_to_the_folder_of_its_directory", async () => {
    await usePdfBatchStore.getState().start([job("a", ["Uni"]), job("b", ["Uni", "Maths"])], "root1");
    expect(folderResolver).toHaveBeenCalledWith("root1");
    expect(resolver.mock.calls.map((c) => c[0])).toEqual([["Uni"], ["Uni", "Maths"]]);
    expect(vi.mocked(importPdfAsBook).mock.calls[1][1]).toMatchObject({ title: "b" });
  });

  it("folderResolver_is_not_called_for_a_refused_pdf", async () => {
    vi.mocked(importPdfAsBook).mockRejectedValue(new Error("That file is not a PDF."));
    await usePdfBatchStore.getState().start([job("a", ["Only"])], null);
    expect(resolver).not.toHaveBeenCalled();
    expect(usePdfBatchStore.getState().failures).toHaveLength(1);
  });
});
