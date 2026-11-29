import * as React from "react";
import { ClipboardPaste, ImageIcon, ImagePlus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api, getApiErrorMessage } from "@/lib/api";
import type { ImportBatchDetail } from "@/lib/types";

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
}: {
  batch: ImportBatchDetail;
  canWrite: boolean;
  /** True while the item is being added: the picture it gets must not change now. */
  locked?: boolean;
  onChange: (batch: ImportBatchDetail) => void;
  /** Told while a change of the picture is on its way, so nothing is added meanwhile. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const picture = (batch.metadata.product_picture as ProductPicture | undefined) ?? null;
  const note = typeof batch.metadata.product_picture_note === "string"
    ? batch.metadata.product_picture_note : null;
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const run = (request: () => Promise<ImportBatchDetail>) => {
    if (busy || locked) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    request()
      .then(onChange)
      .catch((caught) => setError(getApiErrorMessage(caught)))
      .finally(() => {
        setBusy(false);
        onBusyChange?.(false);
      });
  };
  const disabled = busy || locked;

  const use = (file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("That is not a picture. Choose or paste an image.");
      return;
    }
    const form = new FormData();
    form.append("file", file);
    run(() => api.postForm<ImportBatchDetail>(`/imports/${batch.id}/picture`, form));
  };

  // On a phone there is no paste key: the button asks the browser for the clipboard.
  const pasteFromClipboard = async () => {
    setError(null);
    try {
      for (const entry of await navigator.clipboard.read()) {
        const type = entry.types.find((candidate) => candidate.startsWith("image/"));
        if (!type) continue;
        const blob = await entry.getType(type);
        use(new File([blob], `pasted.${type.split("/")[1] ?? "png"}`, { type }));
        return;
      }
      setError("There is no picture to paste. Copy a picture first.");
    } catch {
      setError("The picture could not be pasted. Choose a file instead.");
    }
  };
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
        {picture ? (
          <img
            src={`/api/v1/imports/${batch.id}/picture?v=${picture.version}`}
            alt="The product picture that will be added to the item"
            className="size-24 shrink-0 rounded-lg border border-border/70 bg-white object-contain"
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
                : "The picture you gave."}{" "}
              It is added to the item when you add the item, as a reference image and not as
              your own photo.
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
                  onClick={() => run(() => api.delete<ImportBatchDetail>(`/imports/${batch.id}/picture`))}
                >
                  <Trash2 />
                  Remove picture
                </Button>
              )}
            </div>
          )}
          {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
        </div>
      </div>
    </section>
  );
}
