export interface LocalTrack {
  readonly id: number;
  readonly file: File;
}

const DATABASE = "mafia-dashboard.local-music";
const TRACKS = "tracks";
const BY_LIBRARY = "by-library";
const BY_CLUB = "by-club";

export type FileDeck = "local" | "ipad";

export const localMusicLibraryKey = (
  clubId: string,
  userId: string,
  deck: FileDeck = "local",
): string => JSON.stringify([clubId, userId, deck]);

function clubForLibrary(libraryKey: string): string {
  const parts: unknown = JSON.parse(libraryKey);
  if (!Array.isArray(parts) || parts.length !== 3) {
    throw new Error("Invalid local music library key.");
  }
  const [clubId, userId, deck] = parts as unknown[];
  if (
    typeof clubId !== "string" ||
    typeof userId !== "string" ||
    (deck !== "local" && deck !== "ipad") ||
    libraryKey !== localMusicLibraryKey(clubId, userId, deck)
  ) {
    throw new Error("Invalid local music library key.");
  }
  return clubId;
}

function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Local music storage is unavailable."));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Local music storage is blocked by another connection."));
    };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      if (blocked) {
        request.transaction?.abort();
        return;
      }
      const tracks = request.result.createObjectStore(TRACKS, {
        keyPath: "id",
        autoIncrement: true,
      });
      tracks.createIndex(BY_LIBRARY, ["libraryKey", "id"], { unique: true });
      tracks.createIndex(BY_CLUB, "clubId");
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

type OnSuccess = <T>(request: IDBRequest<T>, handle: (value: T) => void) => void;

async function withTracks<T>(
  mode: "readonly" | "readwrite",
  run: (tracks: IDBObjectStore, onSuccess: OnSuccess, finish: (value: T) => void) => void,
): Promise<T> {
  const db = await openLibrary();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(TRACKS, mode);
      let result: { value: T } | undefined;
      let failure: { cause: unknown } | undefined;
      tx.oncomplete = () => {
        if (result) resolve(result.value);
        else reject(new Error("Local music storage did not return a result."));
      };
      tx.onabort = () =>
        reject(
          failure ? failure.cause : (tx.error ?? new Error("Local music storage was aborted.")),
        );

      // Native request errors abort the transaction by default. Also abort on synchronous
      // errors (e.g. a File fails to clone after earlier additions were queued).
      const guard = (step: () => void) => {
        try {
          step();
        } catch (cause) {
          failure = { cause };
          tx.abort();
        }
      };
      const onSuccess: OnSuccess = (request, handle) => {
        request.onsuccess = () => guard(() => handle(request.result));
      };
      guard(() => run(tx.objectStore(TRACKS), onSuccess, (value) => (result = { value })));
    });
  } finally {
    db.close();
  }
}

type FinishPlaylist = (playlist: readonly LocalTrack[]) => void;

function readPlaylist(
  tracks: IDBObjectStore,
  onSuccess: OnSuccess,
  libraryKey: string,
  finish: FinishPlaylist,
): void {
  // Index order is occurrence ID order within this library. File handles are
  // structured-cloned by IndexedDB; no audio data is materialized in JS arrays.
  const range = IDBKeyRange.bound([libraryKey, 0], [libraryKey, Infinity]);
  onSuccess(tracks.index(BY_LIBRARY).getAll(range), (rows) => {
    finish(
      (rows as LocalTrack[]).map(({ id, file }) => {
        if (!Number.isSafeInteger(id) || !(file instanceof File)) {
          throw new Error("Invalid local music track in storage.");
        }
        return { id, file };
      }),
    );
  });
}

export const readLocalPlaylist = (libraryKey: string): Promise<readonly LocalTrack[]> =>
  withTracks("readonly", (tracks, onSuccess, finish) => {
    readPlaylist(tracks, onSuccess, libraryKey, finish);
  });

export const appendLocalTracks = (
  libraryKey: string,
  files: readonly File[],
): Promise<readonly LocalTrack[]> =>
  withTracks("readwrite", (tracks, onSuccess, finish) => {
    const clubId = clubForLibrary(libraryKey);
    for (const file of files) tracks.add({ clubId, libraryKey, file });
    readPlaylist(tracks, onSuccess, libraryKey, finish);
  });

export const removeLocalTrack = (libraryKey: string, id: number): Promise<readonly LocalTrack[]> =>
  withTracks("readwrite", (tracks, onSuccess, finish) => {
    // Check ownership with an index key only: a foreign ID never reads or deletes its File.
    onSuccess(tracks.index(BY_LIBRARY).getKey([libraryKey, id]), (key) => {
      if (key !== undefined) tracks.delete(key);
      readPlaylist(tracks, onSuccess, libraryKey, finish);
    });
  });

export async function clearLocalMusicForClub(clubId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await withTracks<void>("readwrite", (tracks, onSuccess, finish) => {
    onSuccess(tracks.index(BY_CLUB).openKeyCursor(IDBKeyRange.only(clubId)), (cursor) => {
      if (cursor) {
        tracks.delete(cursor.primaryKey);
        cursor.continue();
      } else finish();
    });
  });
}

export async function clearLocalMusic(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await withTracks<void>("readwrite", (tracks, onSuccess, finish) => {
    onSuccess(tracks.clear(), () => finish());
  });
}
