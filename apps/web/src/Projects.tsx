import React, { useState, useEffect } from 'react';
import { Icon } from './ui.tsx';
import { dict } from './i18n.ts';
import type { Locale } from './i18n.ts';

export function Projects({
  rooms,
  current,
  onSelect,
  onCreate,
  locale = 'en',
}: {
  rooms: any[];
  current: string;
  onSelect: (id: string) => void;
  onCreate: () => void;
  locale?: Locale;
}) {
  const t = dict(locale).projects;
  const [search, setSearch] = useState(''),
    [searchOpen, setSearchOpen] = useState(false),
    [archived, setArchived] = useState(false);
  const filtered = rooms.filter((r) =>
    r.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const currentArchived = !!rooms.find((r) => r.id === current)?.archived;
  useEffect(() => {
    if (currentArchived) setArchived(true);
  }, [current, currentArchived]);
  const showArchived = archived;
  const rows = (list: any[]) =>
    list.map((r) => (
      <button
        key={r.id}
        className={'project-row ' + (r.id === current ? 'selected' : '')}
        aria-current={r.id === current ? 'page' : undefined}
        title={r.name}
        onClick={() => onSelect(r.id)}
      >
        <Icon name="folder" />
        <span>{r.name}</span>
        {!!r.pinned && <Icon name="pin" />}
      </button>
    ));
  return (
    <nav className="projects" aria-label={t.heading}>
      <div className="projects-heading">
        <span>{t.heading}</span>
        <button
          className="icon-button"
          aria-label={t.searchProjects}
          aria-expanded={searchOpen}
          onClick={() => {
            setSearchOpen(!searchOpen);
            setSearch('');
          }}
        >
          <Icon name="search" />
        </button>
        <button
          className="icon-button"
          aria-label={t.newProject}
          title={t.newProject}
          onClick={onCreate}
        >
          <Icon name="plus" />
        </button>
      </div>
      {searchOpen && (
        <input
          className="project-search"
          aria-label={t.searchProjectName}
          autoFocus
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      <div className="project-list">
        {rows(filtered.filter((r) => !r.archived))}
        {!filtered.some((r) => !r.archived) && (
          <p className="muted empty-projects">
            {search ? t.noMatches : t.noProjects}
          </p>
        )}
      </div>
      {rooms.some((r) => r.archived) && (
        <>
          <button
            className="archive-toggle"
            aria-expanded={showArchived}
            onClick={() => setArchived(!archived)}
          >
            <Icon name="chevron" />
            {t.archived}
          </button>
          {showArchived && (
            <div className="archived-projects">
              {rows(filtered.filter((r) => r.archived))}
            </div>
          )}
        </>
      )}
    </nav>
  );
}
