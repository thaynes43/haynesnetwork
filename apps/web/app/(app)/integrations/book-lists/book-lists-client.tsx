'use client';

// ADR-127 / DESIGN-056 D-08 (PLAN-092 S3) — Book lists: FIND a book, keep it on MY LISTS, and ask for its ebook or
// audiobook (MY REQUESTS). Three ?tab= views over one route, like the Goodreads page. Saving and asking are separate
// buttons with separate words. A saved list never needs Open Library, so an outage only ever stops Find. A book shows
// once everywhere, its ebook and audiobook side by side, and one Request book press looks for both (ADR-128). What the
// page says about asking lives in REQUEST_WORDS.
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { ConfirmButton } from '@hnet/ui';
import { KindIcon } from '@/components/kind-icon';
import { MediaPoster } from '@/components/cards';
import { describeMutationError } from '@/lib/app-error';
import {
  FORMAT_NAME,
  LABEL_TONE,
  REQUEST_WORDS,
  bookByline,
  currentRequests,
  bookSearchInput,
  elsewhereLinks,
  type BookCandidateWire,
  type BookFormat,
  type BookFormatState,
  type BookRequestEntry,
} from '@/lib/book-lists';
import { trpc, type RouterOutputs } from '@/lib/trpc-client';

type SearchResult = RouterOutputs['bookLists']['search'];
type ListSummary = RouterOutputs['bookLists']['lists'][number];
type FoundBook = Extract<SearchResult, { outcome: 'ok' }>['books'][number];
type RequestEntry = BookRequestEntry;
/** What a format slot needs to know about its book, wherever the row is. */
interface SlotBook {
  book: { workKey: string; title: string };
  requestable: boolean;
  states: Record<BookFormat, BookFormatState>;
}

const FORMATS = ['ebook', 'audiobook'] as const;
const DEFAULT_LIST = 'Want to read';

// ---------------------------------------------------------------------------
// One book, wherever it shows
// ---------------------------------------------------------------------------

function BookRow({
  book,
  coverUrl,
  detail,
  formats,
  action,
  note,
  noteId,
}: {
  book: { workKey: string; title: string; authors: string[] };
  coverUrl: string | null;
  detail: string;
  formats: ReactNode;
  action?: ReactNode;
  /** Left out where a row never speaks (My requests), which then holds no message line. */
  note?: string | null;
  /** So a control in the row can be described by its message. */
  noteId?: string;
}) {
  return (
    <li className="bl-row" data-testid="book-row" data-work={book.workKey}>
      <div className="bl-row__cover">
        <MediaPoster posterUrl={coverUrl} kind="book" alt="" referrerPolicy="no-referrer" />
      </div>
      <div className="bl-row__body">
        <h3 className="bl-row__title">{book.title}</h3>
        <p className="bl-row__by">{detail}</p>
        <p className="bl-row__links">
          Find it elsewhere:{' '}
          {elsewhereLinks(book).map((link, index) => (
            <span key={link.name}>
              {index > 0 ? ' · ' : null}
              <a
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${link.name}: ${book.title} (opens in a new tab)`}
              >
                {link.name}
              </a>
            </span>
          ))}
        </p>
      </div>
      <div className="bl-row__actions">
        {formats}
        {action}
      </div>
      {/* Always one line tall (two on a phone), so a message never moves the rows below it (ADR-015). */}
      {note !== undefined ? (
        <p className="bl-row__note" role="status" id={noteId}>
          {note}
        </p>
      ) : null}
    </li>
  );
}

function FormatState({
  format,
  state,
  focusRef,
}: {
  format: BookFormat;
  state: BookFormatState;
  focusRef?: Ref<HTMLElement>;
}) {
  if (!state.label) return null;
  const text = `${FORMAT_NAME[format]}: ${state.label}`;
  const className = `bl-format bl-format--${LABEL_TONE[state.label]}`;
  return state.libraryItemId ? (
    <Link
      ref={focusRef as Ref<HTMLAnchorElement>}
      className={className}
      href={`/library/books/${state.libraryItemId}?from=book-lists`}
      data-testid={`format-${format}`}
    >
      {text}
    </Link>
  ) : (
    <span
      ref={focusRef}
      tabIndex={focusRef ? -1 : undefined}
      className={className}
      data-testid={`format-${format}`}
    >
      {text}
    </span>
  );
}

/** The latest word on each format: my requests first, then what the row was loaded with, then a press just made. */
function formatStates(
  found: SlotBook,
  entry: RequestEntry | undefined,
  sent: boolean,
): Record<BookFormat, BookFormatState> {
  const of = (format: BookFormat): BookFormatState => {
    const asked = entry?.formats[format];
    if (asked?.requested && asked.label) return asked;
    if (found.states[format].label) return found.states[format];
    return { label: sent ? 'Looking for it' : null, libraryItemId: null };
  };
  return { ebook: of('ebook'), audiobook: of('audiobook') };
}

/** The formats a press would look for: those neither in the library nor requested. */
const openFormats = (states: Record<BookFormat, BookFormatState>) =>
  FORMATS.filter((format) => !states[format].label);

/** What the row says before a press when only one format is left to look for; nothing otherwise. */
function useRequestHint(found: SlotBook): string | null {
  const requestsQ = trpc.bookLists.requests.useQuery();
  const entry = currentRequests(requestsQ.data).find((r) => r.workKey === found.book.workKey);
  const states = formatStates(found, entry, false);
  const [left, ...rest] = openFormats(states);
  if (!left || rest.length > 0 || !found.requestable) return null;
  const have = left === 'ebook' ? 'audiobook' : 'ebook';
  return REQUEST_WORDS.onlyOther(have, states[have].label === 'In your library');
}

interface RequestSlotsProps {
  found: SlotBook;
  /** Find only: `null` while the lists are still loading, so an already saved book is not saved twice. */
  saved?: boolean | null;
  save?: () => Promise<unknown>;
  onNote: (note: string | null) => void;
  /** The row's message line, and whether it shows the one-format hint right now (another message may stand there). */
  noteId: string;
  noteIsHint: boolean;
}

/**
 * The ebook and audiobook side by side, and one Request book button over the formats still to look for: both
 * columns, or the one left. A press fills the same boxes with the states, so it only changes the words (ADR-015). A
 * request needs a saved book (D-04), so asking for an unsaved one saves it first.
 */
function RequestSlots({ found, saved, save, onNote, noteId, noteIsHint }: RequestSlotsProps) {
  const utils = trpc.useUtils();
  const requestsQ = trpc.bookLists.requests.useQuery();
  const request = trpc.bookLists.request.useMutation();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  // The pressed button is gone once its answer shows, so the keyboard's place moves to the first state it asked for.
  const [target, setTarget] = useState<BookFormat | null>(null);
  const pressed = useRef(false);
  const stateRef = useRef<HTMLElement>(null);
  const hintId = useId();
  const { book, requestable } = found;
  const entry = currentRequests(requestsQ.data).find((r) => r.workKey === book.workKey);
  const states = formatStates(found, entry, sent);
  const open = openFormats(states);
  const answered = target !== null && states[target].label !== null;
  useEffect(() => {
    if (!answered || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === document.body) stateRef.current?.focus({ preventScroll: true });
  }, [answered]);

  const press = async () => {
    if (busy) return;
    const looking = open;
    setBusy(true);
    pressed.current = true;
    setTarget(looking[0] ?? null);
    onNote(null);
    const ask = () => request.mutateAsync({ workKey: book.workKey });
    let problem: string | null = null;
    try {
      if (save && !saved) await save();
      try {
        await ask();
      } catch (error) {
        // Taken off its list in another tab since this page read the lists.
        if (codeOf(error) !== 'NOT_FOUND') throw error;
        await Promise.all([utils.bookLists.lists.invalidate(), utils.bookLists.list.invalidate()]);
        if (!save) throw error;
        await save();
        await ask();
      }
      setSent(true);
    } catch (error) {
      problem =
        codeOf(error) === 'NOT_FOUND'
          ? REQUEST_WORDS.notOnList
          : failure(error, REQUEST_WORDS.failed);
    }
    // Also after an error: a lost reply may still have made the request, and then there is nothing to report.
    await utils.bookLists.requests.invalidate();
    const mine = currentRequests(utils.bookLists.requests.getData()).find(
      (r) => r.workKey === book.workKey,
    );
    const made = looking.every((format) => mine?.formats[format].requested);
    const failed = problem !== null && !made;
    if (failed) pressed.current = false;
    onNote(failed ? problem : REQUEST_WORDS.done(looking));
    setBusy(false);
  };

  const first = open[0];
  // With one format left the button says which, through the row's message (or a hidden copy while another message
  // stands there).
  const left = open.length === 1 && requestable ? first : undefined;
  const hint = left
    ? REQUEST_WORDS.onlyOther(
        left === 'ebook' ? 'audiobook' : 'ebook',
        states[left === 'ebook' ? 'audiobook' : 'ebook'].label === 'In your library',
      )
    : null;
  const describedBy = hint ? (noteIsHint ? noteId : hintId) : undefined;
  return (
    <>
      {hint && !noteIsHint ? (
        <span id={hintId} hidden>
          {hint}
        </span>
      ) : null}
      {FORMATS.map((format) => {
        if (states[format].label)
          return (
            <FormatState
              key={format}
              format={format}
              state={states[format]}
              focusRef={format === target ? stateRef : undefined}
            />
          );
        if (format !== first) return null;
        if (!requestable)
          return open.map((closed) => (
            <span
              key={closed}
              className="bl-format bl-format--muted"
              data-testid={`format-${closed}`}
            >
              {FORMAT_NAME[closed]}: {REQUEST_WORDS.notEnglish}
            </span>
          ));
        return (
          <button
            key="request"
            type="button"
            className={`btn bl-format${open.length > 1 ? ' bl-format--wide' : ''}`}
            data-testid="request-book"
            data-formats={open.join(' ')}
            disabled={requestsQ.isPending || saved === null}
            aria-disabled={busy || undefined}
            aria-label={`${busy ? REQUEST_WORDS.busy : REQUEST_WORDS.button}: ${book.title}`}
            aria-describedby={describedBy}
            onClick={() => void press()}
          >
            {busy ? REQUEST_WORDS.busy : REQUEST_WORDS.button}
          </button>
        );
      })}
    </>
  );
}

const codeOf = (error: unknown) =>
  (error as { data?: { code?: string } | null } | null)?.data?.code;

/** The server's own words when it refused; plain words for anything else, a rejected input's raw details included. */
const failure = (error: unknown, fallback: string): string =>
  codeOf(error) === 'UNPROCESSABLE_CONTENT' ? describeMutationError(error) : fallback;

// ---------------------------------------------------------------------------
// Find
// ---------------------------------------------------------------------------

interface FindState {
  words: string;
  author: string;
  result: SearchResult | null;
  error: string | null;
}
const EMPTY_FIND: FindState = { words: '', author: '', result: null, error: null };

function FindTab({
  find,
  setFind,
  lists,
  failed,
  listId,
  onListId,
}: {
  find: FindState;
  setFind: (change: Partial<FindState>) => void;
  lists: ListSummary[] | undefined;
  failed: boolean;
  listId: string | null;
  onListId: (id: string) => void;
}) {
  const search = trpc.bookLists.search.useMutation({
    onSuccess: (result) => setFind({ result, error: null }),
    onError: (error) =>
      setFind({
        result: null,
        // A search is only ever refused for what was typed, such as a mistyped ISBN, and the server says which.
        error:
          codeOf(error) === 'BAD_REQUEST'
            ? describeMutationError(error)
            : 'That search didn’t go through. Try again.',
      }),
  });
  const query = bookSearchInput(find.words, find.author);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (query && !search.isPending) search.mutate(query);
  };
  const { result } = find;
  const status = search.isPending
    ? 'Searching… This can take a few seconds.'
    : find.error
      ? null
      : result?.outcome === 'unavailable'
        ? null
        : result?.stale
          ? 'Open Library isn’t answering, so these are from an earlier search.'
          : result?.books.length
            ? `${result.books.length} ${result.books.length === 1 ? 'book' : 'books'} found`
            : null;

  return (
    <>
      <form className="card bl-search" onSubmit={onSubmit} role="search">
        <label className="field bl-search__words">
          <span>Title, ISBN or any words</span>
          <input
            type="search"
            className="integrations-input"
            value={find.words}
            maxLength={300}
            autoComplete="off"
            onChange={(e) => setFind({ words: e.target.value })}
            data-testid="book-search-words"
          />
        </label>
        <label className="field bl-search__author">
          <span>Author (optional)</span>
          <input
            type="search"
            className="integrations-input"
            value={find.author}
            maxLength={300}
            autoComplete="off"
            onChange={(e) => setFind({ author: e.target.value })}
            data-testid="book-search-author"
          />
        </label>
        <button
          type="submit"
          className="btn primary bl-search__go"
          disabled={!query || search.isPending}
          data-testid="book-search-go"
        >
          Search
        </button>
        <label className="field bl-search__list">
          <span>Save books to</span>
          <select
            className="integrations-input"
            value={listId ?? ''}
            disabled={!lists?.length}
            onChange={(e) => onListId(e.target.value)}
            data-testid="book-save-list"
          >
            {lists?.length ? (
              lists.map((list) => (
                <option key={list.id} value={list.id}>
                  {list.name}
                </option>
              ))
            ) : (
              <option value="">{DEFAULT_LIST}</option>
            )}
          </select>
        </label>
        <p className="field-hint bl-search__hint">
          {failed && !lists
            ? 'Your lists didn’t load, so you can’t save or request yet. Reload the page.'
            : REQUEST_WORDS.savesFirst}
        </p>
      </form>

      <p className="bl-status" role="status" data-testid="book-search-status">
        {status}
      </p>
      {find.error ? (
        <p className="field-error" role="alert" data-testid="book-search-error">
          {find.error}
        </p>
      ) : result?.outcome === 'unavailable' ? (
        <section className="card empty-state" role="alert" data-testid="book-search-unavailable">
          <p>
            <strong>Search is unavailable right now.</strong>
          </p>
          <p>
            Your lists and requests still work. Try again in a minute, or add the author: that
            search is quicker.
          </p>
        </section>
      ) : result && result.books.length === 0 ? (
        <section className="card empty-state" data-testid="book-search-empty">
          <p>
            <strong>No books found.</strong>
          </p>
          <p>Check the spelling, or try the title with fewer words.</p>
        </section>
      ) : result ? (
        // A new search starts each row clean, so an old message never sits on a new result.
        <ul
          key={search.submittedAt}
          className="bl-rows"
          aria-label="Search results"
          aria-busy={search.isPending}
        >
          {result.books.map((found) => (
            <FoundRow key={found.book.workKey} found={found} lists={lists} listId={listId} />
          ))}
        </ul>
      ) : null}
    </>
  );
}

function FoundRow({
  found,
  lists,
  listId,
}: {
  found: FoundBook;
  lists: ListSummary[] | undefined;
  listId: string | null;
}) {
  const utils = trpc.useUtils();
  const [note, setNote] = useState<string | null>(null);
  const add = trpc.bookLists.addItem.useMutation({
    onSettled: () =>
      Promise.all([utils.bookLists.lists.invalidate(), utils.bookLists.list.invalidate()]),
  });
  const { book } = found;
  const saved = lists?.find((l) => l.id === listId)?.workKeys.includes(book.workKey) ?? false;
  const savedAnywhere = lists?.some((l) => l.workKeys.includes(book.workKey)) ?? null;
  const hint = useRequestHint(found);
  const noteId = useId();
  const saveLabel = saved ? 'Saved' : add.isPending ? 'Saving…' : 'Save';
  const save = () => add.mutateAsync({ listId, book: book as BookCandidateWire });
  const onSave = async () => {
    if (saved || add.isPending) return;
    setNote(null);
    try {
      await save();
      setNote('Saved to your list.');
    } catch (error) {
      setNote(failure(error, 'That didn’t save. Try again.'));
    }
  };
  return (
    <BookRow
      book={book}
      coverUrl={found.coverUrl}
      detail={bookByline(book.authors, book.firstPublishYear)}
      note={note ?? hint}
      noteId={noteId}
      formats={
        <RequestSlots
          found={found}
          saved={savedAnywhere}
          save={save}
          onNote={setNote}
          noteId={noteId}
          noteIsHint={note === null && hint !== null}
        />
      }
      action={
        <button
          type="button"
          className="btn bl-save"
          disabled={!lists}
          aria-disabled={saved || add.isPending || undefined}
          aria-label={`${saveLabel}: ${book.title}`}
          onClick={() => void onSave()}
          data-testid="book-save"
        >
          {saveLabel}
        </button>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// My lists
// ---------------------------------------------------------------------------

function ListsTab({
  lists,
  failed,
  listId,
  onListId,
  onFind,
}: {
  lists: ListSummary[] | undefined;
  failed: boolean;
  listId: string | null;
  onListId: (id: string | null) => void;
  onFind: () => void;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const create = trpc.bookLists.createList.useMutation({
    onSuccess: async (list) => {
      setName('');
      await utils.bookLists.lists.invalidate();
      onListId(list.id);
    },
  });
  const current = lists?.find((l) => l.id === listId);
  return (
    <>
      <form
        className="bl-newlist"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !create.isPending) create.mutate({ name });
        }}
      >
        <label className="field">
          <span>New list</span>
          <input
            type="text"
            className="integrations-input"
            value={name}
            maxLength={80}
            aria-invalid={create.isError || undefined}
            onChange={(e) => {
              setName(e.target.value);
              if (create.isError) create.reset();
            }}
            data-testid="new-list-name"
          />
        </label>
        <button
          type="submit"
          className="btn"
          disabled={!name.trim() || create.isPending}
          data-testid="new-list-create"
        >
          Create list
        </button>
        <p className="bl-row__note" role="status" data-testid="new-list-note">
          {create.isError ? failure(create.error, 'That list wasn’t created. Try again.') : null}
        </p>
      </form>

      {!lists ? (
        <p role="status">{failed ? 'Your lists didn’t load. Try again.' : 'Loading your lists…'}</p>
      ) : lists.length === 0 ? (
        <section className="card empty-state" data-testid="lists-empty">
          <p>
            <strong>No lists yet.</strong>
          </p>
          <p>Save a book from Find and it goes on a list called “{DEFAULT_LIST}”.</p>
          <p>
            <button type="button" className="btn" onClick={onFind}>
              Find a book
            </button>
          </p>
        </section>
      ) : (
        <>
          <div className="bl-lists" role="group" aria-label="Your lists">
            {lists.map((list) => (
              <button
                key={list.id}
                type="button"
                className="btn dir-filter bl-lists__one"
                aria-pressed={list.id === listId}
                onClick={() => onListId(list.id)}
              >
                {list.name} ({list.workKeys.length})
              </button>
            ))}
          </div>
          {current ? (
            <OneList key={current.id} list={current} onDeleted={() => onListId(null)} />
          ) : null}
        </>
      )}
    </>
  );
}

function OneList({ list, onDeleted }: { list: ListSummary; onDeleted: () => void }) {
  const utils = trpc.useUtils();
  const listQ = trpc.bookLists.list.useQuery({ listId: list.id }, { refetchOnWindowFocus: true });
  const [name, setName] = useState(list.name);
  const refresh = () =>
    Promise.all([utils.bookLists.lists.invalidate(), utils.bookLists.list.invalidate()]);
  const rename = trpc.bookLists.renameList.useMutation({ onSuccess: refresh });
  const remove = trpc.bookLists.deleteList.useMutation({
    // The refreshed lists drop this one first, so nothing asks for a list that is gone.
    onSuccess: async () => {
      await utils.bookLists.lists.invalidate();
      onDeleted();
    },
  });
  const items = listQ.data?.items;
  const error = rename.error ?? remove.error;
  return (
    <section className="card bl-list" aria-label={list.name} data-testid="book-list">
      <form
        className="bl-list__head"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && name.trim() !== list.name) rename.mutate({ listId: list.id, name });
        }}
      >
        <label className="field">
          <span>List name</span>
          <input
            type="text"
            className="integrations-input"
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              if (rename.isError) rename.reset();
            }}
            data-testid="list-name"
          />
        </label>
        <button
          type="submit"
          className="btn"
          disabled={!name.trim() || name.trim() === list.name || rename.isPending}
          data-testid="list-rename"
        >
          Rename
        </button>
        <ConfirmButton
          className="btn danger"
          disabled={remove.isPending}
          label="Delete list"
          confirmLabel="Confirm?"
          restingAriaLabel={`Delete the list ${list.name}. Click twice to confirm.`}
          confirmAriaLabel={`Confirm deleting the list ${list.name}`}
          onConfirm={() => remove.mutate({ listId: list.id })}
          data-testid="list-delete"
        />
        <p className="bl-row__note" role="status" data-testid="list-note">
          {error
            ? failure(error, 'That change didn’t go through. Try again.')
            : 'Deleting a list keeps your requests.'}
        </p>
      </form>
      {!items ? (
        <p role="status">
          {listQ.isError ? 'This list didn’t load. Try again.' : 'Loading this list…'}
        </p>
      ) : items.length === 0 ? (
        <p className="muted" data-testid="list-empty">
          Nothing on this list yet.
        </p>
      ) : (
        <ul className="bl-rows" aria-label={`Books on ${list.name}`}>
          {items.map((item) => (
            <ListRow key={item.itemId} item={item} onRemoved={refresh} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ListRow({
  item,
  onRemoved,
}: {
  item: RouterOutputs['bookLists']['list']['items'][number];
  onRemoved: () => Promise<unknown>;
}) {
  const [note, setNote] = useState<string | null>(null);
  const hint = useRequestHint(item);
  const noteId = useId();
  const remove = trpc.bookLists.removeItem.useMutation({
    onSuccess: onRemoved,
    onError: (error) => setNote(failure(error, 'That didn’t come off the list. Try again.')),
  });
  return (
    <BookRow
      book={item.book}
      coverUrl={item.coverUrl}
      detail={bookByline(item.book.authors, item.book.firstPublishYear)}
      note={note ?? hint}
      noteId={noteId}
      formats={
        <RequestSlots
          found={item}
          onNote={setNote}
          noteId={noteId}
          noteIsHint={note === null && hint !== null}
        />
      }
      action={
        <ConfirmButton
          className="btn danger bl-save"
          disabled={remove.isPending}
          label="Remove"
          confirmLabel="Confirm?"
          restingAriaLabel={`Remove from this list: ${item.book.title}. Click twice to confirm.`}
          confirmAriaLabel={`Confirm removing ${item.book.title}`}
          onConfirm={() => remove.mutate({ itemId: item.itemId })}
          data-testid="book-remove"
        />
      }
    />
  );
}

// ---------------------------------------------------------------------------
// My requests
// ---------------------------------------------------------------------------

function RequestsTab({ onFind }: { onFind: () => void }) {
  const requestsQ = trpc.bookLists.requests.useQuery(undefined, { refetchOnWindowFocus: true });
  const rows = requestsQ.data ? currentRequests(requestsQ.data) : undefined;
  if (!rows)
    return (
      <p role="status">
        {requestsQ.isError ? 'Your requests didn’t load. Try again.' : 'Loading your requests…'}
      </p>
    );
  if (rows.length === 0)
    return (
      <section className="card empty-state" data-testid="requests-empty">
        <p>
          <strong>No requests yet.</strong>
        </p>
        <p>{REQUEST_WORDS.none}</p>
        <p>
          <button type="button" className="btn" onClick={onFind}>
            Find a book
          </button>
        </p>
      </section>
    );
  return (
    <>
      <p className="muted bl-status">{REQUEST_WORDS.checking}</p>
      <ul className="bl-rows" aria-label="Your requests" data-testid="book-requests">
        {rows.map((entry) => (
          <RequestRow key={entry.workKey} entry={entry} />
        ))}
      </ul>
    </>
  );
}

/**
 * One book, its ebook and audiobook side by side, and the day it was first asked for. There is nothing to press: a
 * format with no row (a request from before ADR-128) reads "In your library" when it is, and otherwise "not requested
 * yet". The hourly pass adds that row, except beside a parked request, which gets none; a press in Find or My lists
 * still can.
 */
function RequestRow({ entry }: { entry: RequestEntry }) {
  return (
    <BookRow
      book={entry}
      coverUrl={entry.coverUrl}
      detail={`${bookByline(entry.authors)} · ${REQUEST_WORDS.requestedOn(entry.requestedAt)}`}
      formats={FORMATS.map((format) =>
        entry.formats[format].label ? (
          <FormatState key={format} format={format} state={entry.formats[format]} />
        ) : (
          <span
            key={format}
            className="bl-format bl-format--muted"
            data-testid={`format-${format}`}
          >
            {FORMAT_NAME[format]}: {REQUEST_WORDS.notYet}
          </span>
        ),
      )}
    />
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const TABS = [
  { key: 'find', label: 'Find' },
  { key: 'lists', label: 'My lists' },
  { key: 'requests', label: 'My requests' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export function BookListsClient() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const active: TabKey = TABS.find((t) => t.key === searchParams.get('tab'))?.key ?? 'find';
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // Kept here so a look at My lists doesn't lose the search.
  const [find, setFindState] = useState<FindState>(EMPTY_FIND);
  const setFind = (change: Partial<FindState>) => setFindState((now) => ({ ...now, ...change }));
  const listsQ = trpc.bookLists.lists.useQuery(undefined, { refetchOnWindowFocus: true });
  const lists = listsQ.data;
  const wanted = searchParams.get('list');
  const listId = (lists?.find((l) => l.id === wanted) ?? lists?.[0])?.id ?? null;

  // A bare or unknown ?tab reads as Find; replace, so it adds no history entry (D-19).
  useEffect(() => {
    if (searchParams.get('tab') === active) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', active);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }, [searchParams, active, pathname, router]);

  const urlFor = (tab: TabKey, list: string | null) => {
    const params = new URLSearchParams({ tab });
    if (list) params.set('list', list);
    return `${pathname}?${params.toString()}`;
  };
  const selectTab = (tab: TabKey) => router.push(urlFor(tab, wanted), { scroll: false });
  const selectList = (list: string | null) =>
    router.replace(urlFor(active, list), { scroll: false });

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next =
      e.key === 'ArrowRight'
        ? (index + 1) % TABS.length
        : e.key === 'ArrowLeft'
          ? (index - 1 + TABS.length) % TABS.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? TABS.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    selectTab(TABS[next]!.key);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="integrations-page">
      <div className="gr-head">
        <Link className="btn sm" href="/integrations">
          ‹ Integrations
        </Link>
        <h1 className="page-title gr-head__title">
          <KindIcon kind="book" className="gr-head__icon" /> Book lists
        </h1>
      </div>
      <div className="integrations-intro bl-intro">
        <p className="muted">{REQUEST_WORDS.intro}</p>
        <p className="muted" data-testid="book-request-rule">
          {REQUEST_WORDS.both}
        </p>
      </div>
      <div>
        <div className="library-tabs" role="tablist" aria-label="Book lists views">
          {TABS.map((tab, index) => (
            <button
              key={tab.key}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={`bltab-${tab.key}`}
              aria-selected={active === tab.key}
              aria-controls="bl-panel"
              tabIndex={active === tab.key ? 0 : -1}
              data-testid={`bl-tab-${tab.key}`}
              onClick={() => selectTab(tab.key)}
              onKeyDown={(e) => onTabKeyDown(e, index)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div id="bl-panel" className="bl-panel" role="tabpanel" aria-labelledby={`bltab-${active}`}>
          {active === 'find' ? (
            <FindTab
              find={find}
              setFind={setFind}
              lists={lists}
              failed={listsQ.isError}
              listId={listId}
              onListId={selectList}
            />
          ) : active === 'lists' ? (
            <ListsTab
              lists={lists}
              failed={listsQ.isError}
              listId={listId}
              onListId={selectList}
              onFind={() => selectTab('find')}
            />
          ) : (
            <RequestsTab onFind={() => selectTab('find')} />
          )}
        </div>
      </div>
    </div>
  );
}
