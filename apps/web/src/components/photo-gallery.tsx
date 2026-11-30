import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Star, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";

import { CategoryIcon } from "@/components/category-icon";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CameraUpload } from "@/components/camera-upload";
import { PhotoLightbox } from "@/components/photo-lightbox";
import { Spinner } from "@/components/ui/spinner";
import { api, getApiErrorMessage } from "@/lib/api";
import { queryKeys, useInvalidateInventory } from "@/lib/queries";
import type {
  ItemDetail,
  ItemDetailResponse,
  ItemImage,
  Photo,
  PhotoList,
} from "@/lib/types";
import { useCanWrite } from "@/lib/queries";
import { cn } from "@/lib/utils";

const manageButton =
  "flex size-11 items-center justify-center rounded-full border border-border/70 text-foreground/70 transition-colors hover:text-foreground disabled:opacity-30";

/**
 * The cover photograph beside the item's title. A tap opens the photographs
 * full screen. A reference image or AI illustration that stands for an item
 * without a photograph opens the same way, under its own name. Without any
 * image, the tile adds the first photograph. The
 * other thumbnails, adding, reordering, the cover, deleting and anything passed
 * as `children` (the image source) sit behind "Manage photos".
 */
export function PhotoGallery({
  item,
  representative,
  heading,
  children,
}: {
  item: ItemDetail;
  representative?: ItemImage | null;
  /** The item's title block, shown beside the cover photograph. */
  heading?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const manageId = useId();
  const [managing, setManaging] = useState(false);
  const canWrite = useCanWrite();
  const invalidate = useInvalidateInventory();
  const queryClient = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(item.photos[0]?.id ?? null);
  const [photoToDelete, setPhotoToDelete] = useState<Photo | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    if (activeId && !item.photos.some((photo) => photo.id === activeId)) {
      setActiveId(item.photos[0]?.id ?? null);
    }
    if (!activeId && item.photos[0]) {
      setActiveId(item.photos[0].id);
    }
  }, [item.photos, activeId]);

  const upload = useMutation({
    mutationFn: (files: File[]) => {
      const formData = new FormData();
      files.forEach((file) => formData.append("files", file));
      return api.postForm<PhotoList>(`/items/${item.id}/photos`, formData);
    },
    onSuccess: (response) => {
      queryClient.setQueryData<ItemDetailResponse>(queryKeys.item(item.id), (current) => {
        if (!current) return current;
        return {
          ...current,
          item: { ...current.item, photos: [...current.item.photos, ...response.items] },
        };
      });
      invalidate();
      const first = response.items[0];
      if (first) setActiveId(first.id);
      toast.success(
        response.items.length === 1
          ? "Photograph added"
          : `${response.items.length} photographs added`,
      );
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: (photoId: string) => api.delete<void>(`/photos/${photoId}`),
    onSuccess: (_data, photoId) => {
      queryClient.setQueryData<ItemDetailResponse>(queryKeys.item(item.id), (current) => {
        if (!current) return current;
        return {
          ...current,
          item: {
            ...current.item,
            photos: current.item.photos.filter((photo) => photo.id !== photoId),
          },
        };
      });
      setActiveId((current) => {
        if (current !== photoId) return current;
        return item.photos.find((photo) => photo.id !== photoId)?.id ?? null;
      });
      invalidate();
      toast.success("Photograph removed");
    },
  });

  const reorder = useMutation({
    mutationFn: (photoIds: string[]) =>
      api.put<PhotoList>(`/items/${item.id}/photos/order`, { photo_ids: photoIds }),
    onSuccess: (response) => {
      queryClient.setQueryData<ItemDetailResponse>(queryKeys.item(item.id), (current) => {
        if (!current) return current;
        return { ...current, item: { ...current.item, photos: response.items } };
      });
      invalidate();
      toast.success("Photograph order updated");
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const makeCover = useMutation({
    mutationFn: (photoId: string) =>
      api.post<PhotoList>(`/items/${item.id}/photos/${photoId}/primary`),
    onSuccess: (response) => {
      queryClient.setQueryData<ItemDetailResponse>(queryKeys.item(item.id), (current) => {
        if (!current) return current;
        return { ...current, item: { ...current.item, photos: response.items } };
      });
      invalidate();
      toast.success("Cover photograph updated");
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const active = item.photos.find((photo) => photo.id === activeId) ?? item.photos[0] ?? null;
  const activeIndex = active ? item.photos.findIndex((photo) => photo.id === active.id) : -1;
  const moveActive = (direction: -1 | 1) => {
    if (activeIndex < 0) return;
    const target = activeIndex + direction;
    if (target < 0 || target >= item.photos.length) return;
    const ordered = [...item.photos];
    const current = ordered[activeIndex];
    const replacement = ordered[target];
    if (!current || !replacement) return;
    ordered[activeIndex] = replacement;
    ordered[target] = current;
    reorder.mutate(ordered.map((photo) => photo.id));
  };
  const cover = item.photos[0] ?? null;
  // Without a photograph, the reference image or AI illustration stands for the item.
  // It opens full size like a photograph, under its own name.
  const standIn = cover ? null : (representative ?? null);
  const standInUrl = standIn?.url ?? null;
  const standInThumbnail = standIn?.thumbnail_url ?? standInUrl;
  const standInId = standIn?.id ?? "representative";
  const standInImages = useMemo(
    () =>
      standInUrl ? [{ id: standInId, url: standInUrl, thumbnail_url: standInThumbnail ?? standInUrl }] : [],
    [standInId, standInUrl, standInThumbnail],
  );
  const activeIsCover = Boolean(active && cover && active.id === cover.id);
  const atLimit = item.photos.length >= 20;

  // The image keeps its own shape inside the square, so nothing is cropped.
  const tile =
    "relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-secondary/40 p-1";
  // A 320 px phone keeps the smaller tile, so the title beside it has room.
  const coverTile = cn(tile, "size-24 min-[360px]:size-28 sm:size-32");
  const stripTile = cn(tile, "size-24");
  const tileImage = "max-h-full max-w-full object-contain";
  const coverButton =
    "cursor-zoom-in border-border/75 transition-[border-color] hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
  // Without a photograph or another image, the tile beside the title adds the first one.
  const coverAdds = canWrite && item.photos.length === 0 && !representative?.url;
  const stripAdds = canWrite && !atLimit && !coverAdds;

  // `withIcon`: the tile beside the title also stands for the item, so it keeps the
  // category icon that is shown while the item has no image.
  const addTile = (className: string, withIcon = false) => (
    <div
      data-testid={withIcon ? "item-cover" : undefined}
      className={cn(
        className,
        "flex-col border-dashed border-border bg-transparent",
        withIcon ? "gap-1" : "gap-1.5",
      )}
    >
      {withIcon && !upload.isPending && (
        <CategoryIcon category={item.category?.name} className="size-4 text-foreground/35" />
      )}
      {upload.isPending ? (
        <>
          <Spinner className="size-5" />
          <span className="text-2xs text-muted-foreground">Adding…</span>
        </>
      ) : (
        <>
          <CameraUpload
            compact
            label="Add item photograph"
            busy={upload.isPending}
            onUpload={async (file) => {
              await upload.mutateAsync([file]);
            }}
          />
          <span className="text-2xs text-muted-foreground">Add photo</span>
        </>
      )}
    </div>
  );

  return (
    <div data-testid="item-photos">
      <div className="flex items-start gap-3.5">
        {cover ? (
          <button
            type="button"
            data-testid="item-cover"
            onClick={() => {
              setActiveId(cover.id);
              setLightboxOpen(true);
            }}
            className={cn(coverTile, coverButton)}
            aria-label={
              item.photos.length > 1
                ? `View photograph 1 of ${item.photos.length}`
                : "View photograph 1"
            }
          >
            <img src={cover.thumbnail_url} alt="" className={tileImage} />
            {item.photos.length > 1 && (
              <span
                aria-hidden="true"
                className="absolute bottom-1 right-1 rounded-full bg-background/85 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-foreground/80 backdrop-blur-sm"
              >
                +{item.photos.length - 1}
              </span>
            )}
          </button>
        ) : standIn && standInUrl ? (
          <button
            type="button"
            data-testid="item-cover"
            onClick={() => setLightboxOpen(true)}
            className={cn(coverTile, coverButton, standIn.source_type === "reference" && "bg-white")}
            aria-label={`${standIn.label}: view full size`}
          >
            <img
              src={standInThumbnail ?? standInUrl}
              alt={`${item.name} ${standIn.label.toLowerCase()}`}
              className={tileImage}
            />
            <span className="absolute inset-x-0 bottom-0 truncate bg-background/85 px-1.5 py-0.5 text-center text-2xs text-muted-foreground backdrop-blur-sm">
              {standIn.label}
            </span>
          </button>
        ) : coverAdds ? (
          addTile(coverTile, true)
        ) : (
          <div
            data-testid="item-cover"
            className={cn(
              coverTile,
              "image-placeholder flex-col gap-1.5 border-border/75 px-2 text-center",
            )}
          >
            <CategoryIcon category={item.category?.name} className="size-5 text-foreground/35" />
            <span className="text-2xs leading-tight text-muted-foreground">
              No photograph yet
            </span>
          </div>
        )}

        <div className="min-w-0 flex-1">
          {heading}
          <button
            type="button"
            aria-expanded={managing}
            aria-controls={manageId}
            onClick={() => setManaging((open) => !open)}
            className="mt-0.5 inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-lg text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {canWrite ? "Manage photos" : "About the image"}
            <ChevronDown
              aria-hidden="true"
              className={cn("size-3.5 transition-transform", managing && "rotate-180")}
            />
          </button>
        </div>
      </div>

      {managing && (
        <div id={manageId} className="mt-1 space-y-3">
          {canWrite && (item.photos.length > 0 || stripAdds) && (
            <div
              data-testid="photo-strip"
              className="no-scrollbar flex items-stretch gap-2 overflow-x-auto overflow-y-hidden pb-1"
            >
              {item.photos.map((photo, index) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => setActiveId(photo.id)}
                  className={cn(
                    stripTile,
                    "cursor-pointer transition-[border-color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    photo.id === active?.id ? "border-2 border-foreground/70" : "border-border/75",
                  )}
                  aria-label={`Choose photograph ${index + 1}`}
                  aria-pressed={photo.id === active?.id}
                >
                  <img src={photo.thumbnail_url} alt="" loading="lazy" className={tileImage} />
                  {index === 0 && (
                    <span
                      className="absolute bottom-1 right-1 flex size-4 items-center justify-center rounded-full bg-background/85 text-brass backdrop-blur-sm"
                      title="Cover"
                    >
                      <Star className="size-2.5 fill-current" />
                      <span className="sr-only">Cover</span>
                    </span>
                  )}
                </button>
              ))}
              {stripAdds && addTile(stripTile)}
            </div>
          )}
          {canWrite && active && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-border/65 bg-card/45 px-3.5 py-2">
              <p className="mr-auto text-2xs text-muted-foreground">
                Photograph {activeIndex + 1} of {item.photos.length}
                {activeIsCover ? " · cover" : ""}
                {item.photos.length > 1 ? ". Tap a photo to choose it." : ""}
              </p>
              <button
                type="button"
                onClick={() => moveActive(-1)}
                disabled={activeIndex <= 0 || reorder.isPending}
                className={manageButton}
                aria-label="Move photograph earlier"
              >
                <ChevronLeft className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => moveActive(1)}
                disabled={
                  activeIndex < 0 || activeIndex >= item.photos.length - 1 || reorder.isPending
                }
                className={manageButton}
                aria-label="Move photograph later"
              >
                <ChevronRight className="size-4" />
              </button>
              {!activeIsCover && (
                <button
                  type="button"
                  onClick={() => makeCover.mutate(active.id)}
                  disabled={makeCover.isPending}
                  className={manageButton}
                  aria-label="Set as cover photograph"
                >
                  {makeCover.isPending ? <Spinner className="size-4" /> : <Star className="size-4" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPhotoToDelete(active)}
                className={cn(manageButton, "hover:text-destructive")}
                aria-label="Delete photograph"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          )}
          {children}
        </div>
      )}

      {standIn ? (
        <PhotoLightbox
          open={lightboxOpen}
          onOpenChange={setLightboxOpen}
          photos={standInImages}
          initialPhotoId={standInId}
          itemName={item.name}
          imageLabel={standIn.label}
          onWhite={standIn.source_type === "reference"}
        />
      ) : (
        <PhotoLightbox
          open={lightboxOpen}
          onOpenChange={setLightboxOpen}
          photos={item.photos}
          initialPhotoId={active?.id ?? null}
          onPhotoChange={setActiveId}
          itemName={item.name}
        />
      )}

      <ConfirmDialog
        open={Boolean(photoToDelete)}
        onOpenChange={(open) => {
          if (!open) setPhotoToDelete(null);
        }}
        title="Remove this photograph?"
        description="The image will be deleted from the item. This cannot be undone."
        confirmLabel="Remove photograph"
        onConfirm={async () => {
          if (!photoToDelete) return;
          await remove.mutateAsync(photoToDelete.id);
          setPhotoToDelete(null);
        }}
      />
    </div>
  );
}
