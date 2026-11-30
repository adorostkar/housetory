import * as React from "react";
import { ClipboardPaste, ImageIcon, ImagePlus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api, getApiErrorMessage } from "@/lib/api";
import type { ImportBatchDetail } from "@/lib/types";

/** Why a picture could not be used, in words for the user. */
class PictureProblem extends Error {}

interface ProductPicture {
  origin: "link" | "upload";
  source_name?: string | null;
  version: string;
}

/**
 * The product picture of an import from a link, in its review. The picture shown here
 * is the one the item gets. It can be removed, or replaced by a file or a pasted image,
 * before the item is added.
 */
export function ImportProductPicture({
  batch,
  canWrite,
  locked = false,
  onChange,
  onBusyChange,
  onShownChange,
}: {
  batch: ImportBatchDetail;
  canWrite: boolean;
  /** True while the item is being added: the picture it gets must not change now. */
  locked?: boolean;
  onChange: (batch: ImportBatchDetail) => void;
  /** Told while a change of the picture is on its way, so nothing is added meanwhile. */
  onBusyChange?: (busy: boolean) => void;
  /**
   * Told which picture this browser really shows now: its version once it has loaded,
   * else null. An item is not added with a picture that was not shown.
   */
  onShownChange?: (version: string | null) => void;
}) {
  const picture = (batch.metadata.product_picture as ProductPicture | undefined) ?? null;
  const note = typeof batch.metadata.product_picture_note === "string"
    ? batch.metadata.product_picture_note : null;
  const fileRef = React.useRef<HTMLInputElement>(null);
  // What became of loading the picture, kept with its version: a new picture starts
  // as "not shown yet" by itself.
  const [preview, setPreview] = React.useState<{ version: string; ok: boolean } | null>(null);
  const previewState = !picture ? null
    : preview?.version !== picture.version ? "loading" : preview.ok ? "shown" : "failed";
  const shownVersion = picture && previewState === "shown" ? picture.version : null;
  React.useEffect(() => {
    onShownChange?.(shownVersion);
  }, [onShownChange, shownVersion]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // One change of the picture at a time, from its first step to its last. The refs are
  // read when a step runs, not when the part was drawn: a step that waited (for the
  // clipboard, for the upload) must see what is true now.
  const busyRef = React.useRef(false);
  const lockedRef = React.useRef(locked);
  lockedRef.current = locked;

  const change = async (work: () => Promise<ImportBatchDetail>) => {
    if (busyRef.current || lockedRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      onChange(await work());
    } catch (caught) {
      setError(caught instanceof PictureProblem ? caught.message : getApiErrorMessage(caught));
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  };
  const disabled = busy || locked;

  const upload = (file: File) => {
    if (!file.type.startsWith("image/")) {
      throw new PictureProblem("That is not a picture. Choose or paste an image.");
    }
    // Asked again here: getting the picture may have taken a while.
    if (lockedRef.current) {
      throw new PictureProblem("The item is being added, so its picture was not changed.");
    }
    const form = new FormData();
    form.append("file", file);
    return api.postForm<ImportBatchDetail>(`/imports/${batch.id}/picture`, form);
  };
  const use = (file: File | null | undefined) => {
    if (file) void change(async () => upload(file));
  };

  // On a phone there is no paste key: the button asks the browser for the clipboard.
  // The browser may wait for the user's permission, so the change counts as started
  // from the press: nothing can be added while the picture may still change.
  const pasteFromClipboard = () => change(async () => {
    let entries: ClipboardItems;
    try {
      entries = await navigator.clipboard.read();
    } catch {
      throw new PictureProblem("The picture could not be pasted. Choose a file instead.");
    }
    for (const entry of entries) {
      const type = entry.types.find((candidate) => candidate.startsWith("image/"));
      if (!type) continue;
      const blob = await entry.getType(type);
      return upload(new File([blob], `pasted.${type.split("/")[1] ?? "png"}`, { type }));
    }
    throw new PictureProblem("There is no picture to paste. Copy a picture first.");
  });
  const canReadClipboard = typeof navigator !== "undefined"
    && typeof navigator.clipboard?.read === "function";

  return (
    <section
      aria-label="Product picture"
      // A picture can be pasted with the keyboard while this part has the focus.
      tabIndex={canWrite ? 0 : undefined}
      onPaste={(event) => {
        if (!canWrite || disabled) return;
        const file = Array.from(event.clipboardData.files).find((entry) => entry.type.startsWith("image/"));
        if (!file) return;
        event.preventDefault();
        use(file);
      }}
      className="mt-4 rounded-xl border border-border/70 bg-secondary/30 p-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      <div className="flex items-start gap-3">
        {picture && previewState !== "failed" ? (
          <img
            // A new picture is a new element, so it reports its own loading.
            key={picture.version}
            src={`/api/v1/imports/${batch.id}/picture?v=${picture.version}`}
            alt="The product picture that will be added to the item"
            className="size-24 shrink-0 rounded-lg border border-border/70 bg-white object-contain"
            onLoad={() => setPreview({ version: picture.version, ok: true })}
            onError={() => setPreview({ version: picture.version, ok: false })}
          />
        ) : (
          <span className="flex size-24 shrink-0 items-center justify-center rounded-lg border border-dashed border-border/80 text-muted-foreground">
            <ImageIcon className="size-6" aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1 text-2xs leading-relaxed text-muted-foreground">
          <p className="text-xs font-medium text-foreground">Product picture</p>
          {picture ? (
            <p className="break-words">
              {picture.origin === "link"
                ? `From ${picture.source_name || "the link"}.`
                : "The picture you gave."}
              {previewState !== "failed" && " It is added to the item when you add the item, as a reference image and not as your own photo."}
            </p>
          ) : (
            <p className="break-words">
              {note ? `No picture from the link: ${note}` : "The item is added without a picture."}{" "}
              {canWrite && "You can choose or paste one."}
            </p>
          )}
          {canWrite && (
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  use(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => fileRef.current?.click()}>
                {busy ? <Spinner /> : <ImagePlus />}
                {picture ? "Replace picture" : "Choose picture"}
              </Button>
              {canReadClipboard && (
                <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void pasteFromClipboard()}>
                  <ClipboardPaste />
                  Paste picture
                </Button>
              )}
              {picture && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void change(() => api.delete<ImportBatchDetail>(`/imports/${batch.id}/picture`))}
                >
                  <Trash2 />
                  Remove picture
                </Button>
              )}
            </div>
          )}
          {previewState === "loading" && (
            <p role="status" className="mt-2">
              The picture is loading. The item can be added when you see it.
            </p>
          )}
          {previewState === "failed" && (
            <p role="alert" className="mt-2 text-destructive">
              The picture could not be shown here, so the item cannot be added with it.
              {canWrite && " Replace it, or remove it to add the item without a picture."}
            </p>
          )}
          {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
        </div>
      </div>
    </section>
  );
}
