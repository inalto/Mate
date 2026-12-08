import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../pdf/importBooks", () => ({ importPdfAsBook: vi.fn(), folderResolver: vi.fn() }));

import { usePdfBatchStore } from "../../stores/pdfBatch";
import PdfBatchDialog from "../PdfBatchDialog";

const running = { open: true, stage: "running" as const, total: 40, done: 1, current: "Fisica" };

beforeEach(() => usePdfBatchStore.getState().reset());
afterEach(cleanup);

describe("PdfBatchDialog", () => {
  it("renders nothing while closed", () => {
    const { container } = render(<PdfBatchDialog />);
    expect(container.textContent).toBe("");
  });

  it("shows_progress_and_the_current_file", () => {
    usePdfBatchStore.setState(running);
    render(<PdfBatchDialog />);
    expect(screen.getByRole("dialog", { name: "Importing PDFs" })).toBeTruthy();
    // One file is done: the second is being read.
    expect(screen.getByText(/2 of 40/)).toBeTruthy();
    expect(screen.getByText("Fisica")).toBeTruthy();
  });

  it("cancel_calls_the_store_and_disables_itself", () => {
    usePdfBatchStore.setState(running);
    render(<PdfBatchDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(usePdfBatchStore.getState().cancelling).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Stopping after this file…")).toBeTruthy();
  });

  it("lists_failures_and_the_cancelled_count_when_done", () => {
    usePdfBatchStore.setState({
      open: true,
      stage: "done",
      total: 6,
      done: 3,
      created: 2,
      failures: [{ name: "Huge", reason: "PDF is larger than 50 MiB." }],
      notStarted: 3,
    });
    render(<PdfBatchDialog />);
    expect(screen.getByRole("dialog", { name: "Import finished" })).toBeTruthy();
    expect(screen.getByText("2 books created.")).toBeTruthy();
    expect(screen.getByText("Huge")).toBeTruthy();
    expect(screen.getByText("PDF is larger than 50 MiB.")).toBeTruthy();
    expect(screen.getByText("3 files were not imported because you cancelled.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("escape_does_not_close_while_running", () => {
    usePdfBatchStore.setState(running);
    render(<PdfBatchDialog />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(usePdfBatchStore.getState().open).toBe(true);
  });

  it("escape_closes_when_done", () => {
    usePdfBatchStore.setState({ open: true, stage: "done", created: 1 });
    render(<PdfBatchDialog />);
    expect(screen.getByText("1 book created.")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("says_when_the_folder_has_no_pdfs", () => {
    usePdfBatchStore.setState({ open: true, stage: "done", emptyFolder: true });
    render(<PdfBatchDialog />);
    expect(screen.getByText("There are no PDFs in that folder.")).toBeTruthy();
    expect(screen.queryByText(/books created/)).toBeNull();
  });
});
