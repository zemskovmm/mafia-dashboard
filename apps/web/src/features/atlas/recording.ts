// An append-only local journal. A take is advertised as complete only after
// its final nonempty chunk and the completion marker have both committed.
export type Take = { id: string; type: string; complete: boolean; audio?: Blob };

async function journal<T>(
  run: (store: IDBObjectStore) => IDBRequest<T>,
  write = false,
): Promise<T> {
  let db: IDBDatabase | undefined;
  let tx: IDBTransaction | undefined;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = indexedDB.open("atlas-room-v1", 1);
      timer = setTimeout(() => {
        expired = true;
        reject(Error("Local storage timed out"));
        try {
          tx?.abort();
        } catch {
          /* Already committing. */
        }
      }, 5000);
      request.onupgradeneeded = () => request.result.createObjectStore("audio");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        if (expired) return request.result.close();
        db = request.result;
        try {
          tx = db.transaction("audio", write ? "readwrite" : "readonly");
          tx.onabort = () => reject(tx?.error);
          const operation = run(tx.objectStore("audio"));
          tx.oncomplete = () => resolve(operation.result);
        } catch (error) {
          reject(error);
          tx?.abort();
        }
      };
    });
  } finally {
    clearTimeout(timer);
    db?.close();
  }
}

export const loadRoomVoice = (owner: string): Promise<unknown> =>
  journal((store) => store.get([owner, "voice"]));

export const rememberRoomVoice = (owner: string, pack: string) =>
  journal((store) => store.put(pack, [owner, "voice"]), true);

export const forgetRoomVoice = (owner: string) =>
  journal((store) => store.delete([owner, "voice"]), true);

export async function savedTakes(owner: string): Promise<Take[]> {
  const rows: Take[] = await journal((store) =>
    store.getAll(IDBKeyRange.bound([owner, "takes"], [owner, "takes", []])),
  );
  // Only restore metadata; audio must come from the same owner's frame range.
  return rows
    .filter(
      (row) =>
        typeof row?.id === "string" &&
        Number.isFinite(Date.parse(row.id)) &&
        new Date(row.id).toISOString() === row.id &&
        typeof row.complete === "boolean" &&
        typeof row.type === "string" &&
        /^(?:audio\/(?:webm|mp4|ogg)|video\/(?:webm|mp4))(?:;|$)/i.test(row.type),
    )
    .map(({ id, type, complete }) => ({ id, type, complete }));
}
export async function savedAudio(owner: string, take: Take) {
  if (take.audio) return take.audio;
  const prefix = [owner, "frames", take.id];
  const frames: Blob[] = await journal((store) =>
    store.getAll(IDBKeyRange.bound(prefix, [...prefix, []])),
  );
  if (!frames.length || frames.some((frame) => !(frame instanceof Blob) || !frame.size))
    throw Error("Missing recording");
  return new Blob(frames, { type: take.type });
}

export function captureRoom(
  owner: string,
  stream: MediaStream,
  onBackupError: (id: string) => void,
  onEnd: (take?: Take) => void,
) {
  // An input already muted on grant won't emit another mute event.
  const tracks = stream.getAudioTracks();
  if (!tracks.length || tracks.some((t) => t.muted || !t.enabled || t.readyState !== "live"))
    throw Error("No usable microphone");
  const recorder = new MediaRecorder(stream);
  const id = new Date().toISOString();
  const frames: Blob[] = [];
  let interrupted = false,
    failed = false,
    stopping = false;
  let pending = Promise.resolve();
  const append = (run: (store: IDBObjectStore) => IDBRequest) => {
    pending = pending
      .then(async () => {
        if (!failed) await journal(run, true);
      })
      .catch(() => {
        failed = true;
        onBackupError(id);
      });
  };
  let finished = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const release = () => stream.getTracks().forEach((track) => track.stop());
  const finalize = () => {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    release();
    if (!frames[0]) {
      onEnd();
      return;
    }
    const type = frames[0].type || recorder.mimeType;
    const take = { id, type, complete: stopping && !interrupted };
    if (take.complete) append((store) => store.put(take, [owner, "takes", id]));
    void pending.then(() => onEnd({ ...take, audio: new Blob(frames, { type }) }));
  };
  const recover = () => {
    interrupted = true;
    finalize();
  };
  const stop = () => {
    if (stopping || finished) return;
    stopping = true;
    watchdog = setTimeout(recover, 3000);
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      recover();
    } finally {
      release();
    }
  };
  const interrupt = () => {
    interrupted = true;
    stop();
  };
  for (const track of tracks) {
    track.addEventListener("ended", interrupt, { once: true });
    track.addEventListener("mute", interrupt, { once: true });
  }
  recorder.onerror = interrupt;
  recorder.ondataavailable = ({ data }) => {
    if (finished || !data.size) return;
    const index = frames.push(data) - 1;
    append((store) => {
      // A recoverable take and its first frame must commit together.
      if (!index) {
        const type = data.type || recorder.mimeType;
        store.add({ id, type, complete: false }, [owner, "takes", id]);
      }
      return store.add(data, [owner, "frames", id, index]);
    });
  };
  recorder.onstop = finalize;
  recorder.start(2000);
  return stop;
}
