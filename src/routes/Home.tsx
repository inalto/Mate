import { FilePdf, FilePlus, Folder, Notebook } from "@phosphor-icons/react";
import { useState } from "react";
import { useChromeStore } from "../stores/chrome";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import BookCard from "../components/BookCard";
import { thumbnailUrl, useThumbnailsReady } from "../ipc/thumbnails";
import { dismissRecovery, getRecoveryPageId } from "../lifecycle/close";
import type { Page } from "../model/types";
import { pickAndImportPdfBooks } from "../pdf/importBooks";
import { useNotebookStore } from "../stores/notebook";

function PageRow({ page }: { page: Page }) {
  const ready = useThumbnailsReady();
  return (
    <Link to={`/edit/${page.id}`} className="card row link-row">
      {ready && page.thumbnailVersion > 0 && (
        <img className="page-thumb" alt="" src={thumbnailUrl(page.id, page.thumbnailVersion)} />
      )}
      <span className="grow">{page.title}</span>
      <span className="muted">{new Date(page.updatedAt).toLocaleDateString()}</span>
    </Link>
  );
}

export default function Home() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tree = useNotebookStore((s) => s.tree);
  const store = useNotebookStore.getState();
  const [recoveryId, setRecoveryId] = useState(getRecoveryPageId);
  const recoveryPage = recoveryId ? tree.pages.find((p) => p.id === recoveryId) : undefined;
  const closeRecovery = () => {
    dismissRecovery();
    setRecoveryId(null);
  };

  const newBook = () => {
    // The new notebook's card opens its title for editing.
    void store.createUnit(t("common.untitledBook")).then((u) => useChromeStore.getState().setRenamingUnit(u.id));
  };

  const newPage = async () => {
    const latest = [...tree.sections].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
    const sectionId = latest?.id;
    if (!sectionId) {
      const unit = await store.createUnit(t("home.firstNotebook"));
      const created = useNotebookStore.getState().tree.sections.find((s) => s.unitId === unit.id);
      const first = useNotebookStore.getState().tree.pages.find((p) => p.sectionId === created?.id);
      if (first) navigate(`/edit/${first.id}`);
      return;
    }
    const count = tree.pages.filter((p) => p.sectionId === sectionId).length;
    const page = await store.createPage(sectionId, t("common.pageName", { n: count + 1 }));
    navigate(`/edit/${page.id}`);
  };


  const recentPages = store.recentPages(6);
  const recentBooks = store.unitsByRecent().slice(0, 6);
  const favourites = store.favouritePages();
  const folders = store.childFolders(null);

  return (
    <div className="screen">
      <div className="screen-header">
        <h1>{t("nav.home")}</h1>
      </div>

      {recoveryPage && (
        <div className="card row" role="status">
          <span className="grow">
            {t("home.recovery")} <span className="muted">({recoveryPage.title})</span>
          </span>
          <button type="button" className="btn" onClick={closeRecovery}>{t("home.notNow")}</button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              closeRecovery();
              navigate(`/edit/${recoveryPage.id}`);
            }}
          >
            {t("home.openPage")}
          </button>
        </div>
      )}

      <div className="action-cards">
        <button type="button" className="card" onClick={newBook}>
          <Notebook size={24} />
          {t("home.newBook")}
        </button>
        <button type="button" className="card" onClick={() => void newPage()}>
          <FilePlus size={24} />
          {t("palette.newPage")}
        </button>
        <button type="button" className="card" onClick={() => void pickAndImportPdfBooks()}>
          <FilePdf size={24} />
          {t("home.importPdf")}
        </button>
      </div>

      {folders.length > 0 && (
        <section>
          <h2 className="section-title">{t("library.folders")}</h2>
          <div className="grid">
            {folders.map((f) => (
              <div key={f.id} className="book-card folder-card">
                <button
                  type="button"
                  className="folder-cover"
                  aria-label={t("library.openFolder", { title: f.title })}
                  onClick={() => navigate(`/library?folder=${encodeURIComponent(f.id)}`)}
                >
                  <Folder size={56} weight="duotone" aria-hidden />
                </button>
                <div className="book-title">{f.title}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="section-title">{t("palette.sections.recent")}</h2>
        {recentPages.length === 0 ? (
          <p className="muted">{t("home.noRecentPages")}</p>
        ) : (
          <div className="row-list">
            {recentPages.map((p) => <PageRow key={p.id} page={p} />)}
          </div>
        )}
      </section>

      <section>
        <h2 className="section-title">{t("home.recentBooks")}</h2>
        {recentBooks.length === 0 ? (
          <p className="muted">{t("home.noBooks")}</p>
        ) : (
          <div className="grid">
            {recentBooks.map((u) => <BookCard key={u.id} unit={u} />)}
          </div>
        )}
      </section>

      <section>
        <h2 className="section-title">{t("home.favourites")}</h2>
        {favourites.length === 0 ? (
          <p className="muted">{t("home.noFavourites")}</p>
        ) : (
          <div className="row-list">
            {favourites.map((p) => <PageRow key={p.id} page={p} />)}
          </div>
        )}
      </section>
    </div>
  );
}
