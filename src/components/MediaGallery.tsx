import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";

type Photo = { id: string; primary: boolean; status: string };
function upload(path: string, file: File, onProgress: (n: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/v1" + path);
    xhr.responseType = "json";
    xhr.timeout = 45000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded * 100) / e.total));
    };
    xhr.onload = () =>
      xhr.status === 201 && xhr.response?.data?.image
        ? resolve()
        : reject(
            new Error(
              xhr.response?.error?.message || "Upload failed. Check the file and try again.",
            ),
          );
    xhr.onerror =
      xhr.ontimeout =
      xhr.onabort =
        () => reject(new Error("Connection interrupted. Check saved photos before retrying."));
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

export function MediaGallery({ resource }: { resource: string }) {
  const path = "/media/" + resource;
  const product = resource.startsWith("products/");
  const submission = resource === "submissions/me";
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [file, setFile] = useState<File>();
  const [requestId, setRequestId] = useState("");
  const [target, setTarget] = useState<string>();
  const [preview, setPreview] = useState("");
  const [progress, setProgress] = useState<number>();
  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    const controller = new AbortController();
    api<{ images: Photo[] }>(path, { signal: controller.signal })
      .then((r) => setPhotos(r.images))
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [path]);
  async function change(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
      setFile(undefined);
      setTarget(undefined);
      setMessage(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : errorMessage(e));
    }
    try {
      setPhotos((await api<{ images: Photo[] }>(path)).images);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      setProgress(undefined);
    }
  }
  function picker(id?: string) {
    return (
      <label className="inline-flex cursor-pointer items-center rounded-lg border border-forest-300 px-3 py-2 font-semibold text-forest-800">
        {id ? "Replace" : "Upload photo"}
        <input
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (!f) return;
            setMessage("");
            setFile(undefined);
            setError("");
            if (!["image/png", "image/jpeg", "image/webp"].includes(f.type) || f.size > 3145728) {
              setError("Choose a JPEG, PNG or WebP up to 3 MiB.");
              return;
            }
            setRequestId(crypto.randomUUID());
            setFile(f);
            setTarget(id);
          }}
        />
      </label>
    );
  }
  return (
    <fieldset disabled={busy} className="my-4 min-w-0 space-y-3 text-sm disabled:opacity-70">
      <legend className="font-semibold text-forest-950">
        {submission ? "My photo submissions" : product ? "Product photos" : "Private photos"}
      </legend>
      <p>JPEG, PNG or WebP · 3 MiB each · {photos.length}/5 saved</p>
      <div className="flex flex-wrap gap-3">
        {photos.map((photo) => (
          <div key={photo.id} className="w-36 max-w-full space-y-2">
            <img
              src={"/api/v1" + path + "/" + photo.id}
              alt={photo.primary ? "Primary product photo" : "Saved photo"}
              loading="lazy"
              className="aspect-square w-full rounded-xl bg-forest-100 object-cover"
            />
            {product &&
              (photo.primary ? (
                <strong>Primary</strong>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    void change(
                      () => api(path + "/" + photo.id + "/primary", { method: "PATCH" }),
                      "Primary photo updated.",
                    )
                  }
                >
                  Set primary
                </button>
              ))}
            {submission && <p>Saved privately</p>}
            <div className="flex flex-wrap items-center gap-2">
              {picker(photo.id)}
              <button
                type="button"
                className="text-red-800"
                onClick={() => {
                  if (window.confirm("Remove this photo?"))
                    void change(
                      () => api(path + "/" + photo.id, { method: "DELETE" }),
                      "Photo removed.",
                    );
                }}
              >
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
      {photos.length < 5 && picker()}
      {file && (
        <div className="space-y-2 rounded-xl bg-forest-50 p-3">
          {preview && (
            <img className="max-h-52 rounded-lg" src={preview} alt="Selected photo preview" />
          )}
          <p>
            {target
              ? "Replace the selected saved photo?"
              : product
                ? "Visible in the shop when the product is active."
                : "Only you can view this photo in the app."}
          </p>
          <button
            type="button"
            className="mr-4 rounded-lg bg-forest-900 px-4 py-2 text-white"
            onClick={() =>
              void change(
                () => {
                  setProgress(0);
                  return upload(
                    path + "?requestId=" + requestId + (target ? "&replace=" + target : ""),
                    file,
                    setProgress,
                  );
                },
                submission ? "Submission saved. AI analysis is unavailable." : "Photo saved.",
              )
            }
          >
            {error ? "Retry" : target ? "Confirm replacement" : "Confirm upload"}
          </button>
          <button type="button" onClick={() => setFile(undefined)}>
            Cancel
          </button>
        </div>
      )}
      {progress !== undefined ? (
        <p role="status">
          <progress max="100" value={progress} /> {progress === 100 ? "Verifying…" : progress + "%"}
        </p>
      ) : busy ? (
        <p>Loading…</p>
      ) : null}
      <p role="status">{message}</p>
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
    </fieldset>
  );
}
