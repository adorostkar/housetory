import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PhotoGallery } from "@/components/photo-gallery";
import type { ItemDetail } from "@/lib/types";

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock("@/lib/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queries")>();
  return {
    ...actual,
    useCanWrite: () => access.canWrite,
    useInvalidateInventory: () => vi.fn(),
  };
});

const baseItem: ItemDetail = {
  id: "item-1",
  name: "Heavy drill",
  description: null,
  brand: "Makita",
  model: "HP-2",
  serial_number: null,
  quantity: 1,
  on_loan_quantity: 0,
  condition: "good",
  is_archived: false,
  room: { id: "room-1", name: "Workshop" },
  location: null,
  location_path: [],
  category: null,
  tags: [],
  primary_photo: null,
  purchase: null,
  purchase_info_status: "unrecorded",
  purchase_info_missing_fields: [],
  warranty: null,
  current_value_cents: null,
  current_value_currency: "USD",
  current_value_basis: null,
  current_value_total_cents: null,
  current_value_estimated_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  photos: [],
  documents: [],
  import_source: null,
};

const photo = {
  id: "photo-1",
  original_filename: "drill.jpg",
  content_type: "image/jpeg",
  byte_size: 1000,
  width: 800,
  height: 600,
  sort_order: 0,
  created_at: "2026-01-01T00:00:00Z",
  url: "/api/v1/photos/photo-1/file",
  thumbnail_url: "/api/v1/photos/photo-1/thumbnail",
};

function renderGallery(
  item: ItemDetail,
  representative: ItemDetail["representative_image"] = null,
  children?: React.ReactNode,
  heading?: React.ReactNode,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PhotoGallery item={item} representative={representative} heading={heading}>
          {children}
        </PhotoGallery>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const reference: NonNullable<ItemDetail["representative_image"]> = {
  id: "image-ref",
  source_type: "reference",
  label: "Reference image",
  status: "active",
  url: "/api/v1/item-images/image-ref/file",
  thumbnail_url: "/api/v1/item-images/image-ref/thumbnail",
  width: 1600,
  height: 900,
  source_name: "Example",
  source_url: null,
  source_page_url: null,
  license_note: null,
  retrieved_at: "2026-01-01T00:00:00Z",
  exact_model_confirmed: false,
  model_label: null,
  provider_label: null,
  created_at: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  access.canWrite = true;
});

describe("PhotoGallery", () => {
  it("adds the first photograph from the tile beside the title", async () => {
    renderGallery(baseItem, null, undefined, <h1>Heavy drill</h1>);
    expect(screen.getByRole("heading", { name: "Heavy drill" })).toBeVisible();
    expect(screen.getByText("Add photo")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Take a photo" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Choose a photo" })).toHaveLength(1);

    // The tile already adds a photograph, so "Manage photos" does not repeat it.
    await userEvent.click(screen.getByRole("button", { name: "Manage photos" }));
    expect(screen.getAllByRole("button", { name: "Take a photo" })).toHaveLength(1);
    expect(screen.queryByTestId("photo-strip")).not.toBeInTheDocument();
  });

  it("shows a placeholder and no way to add a photograph to a viewer", () => {
    access.canWrite = false;
    renderGallery(baseItem);
    expect(screen.getByText("No photograph yet")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Take a photo" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "About the image" })).toBeVisible();
  });

  it("shows one larger cover that opens the photographs full screen", async () => {
    renderGallery({
      ...baseItem,
      photos: [photo, { ...photo, id: "photo-2", sort_order: 1 }],
      primary_photo: photo,
    });
    const cover = screen.getByRole("button", { name: "View photograph 1 of 2" });
    expect(cover).toHaveClass("size-24", "min-[360px]:size-28", "sm:size-32");
    expect(cover).toHaveTextContent("+1");
    expect(cover.querySelector("img")).toHaveClass("object-contain");
    expect(cover.querySelector("img")).toHaveAttribute("src", photo.thumbnail_url);
    // The other thumbnails and the add tile wait behind "Manage photos".
    expect(screen.queryByTestId("photo-strip")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Take a photo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(cover);
    expect(screen.getByRole("dialog")).toBeVisible();
    // Closing the viewer gives the focus back to the cover.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(cover).toHaveFocus();
  });

  it("keeps adding, reordering, cover, delete and the image source behind Manage photos", async () => {
    renderGallery(
      {
        ...baseItem,
        photos: [photo, { ...photo, id: "photo-2", sort_order: 1 }],
        primary_photo: photo,
      },
      null,
      <p>image source</p>,
    );
    expect(screen.queryByText("image source")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete photograph" })).not.toBeInTheDocument();

    const manage = screen.getByRole("button", { name: "Manage photos" });
    await userEvent.click(manage);
    expect(manage).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("image source")).toBeVisible();
    expect(screen.getByText(/Photograph 1 of 2 · cover/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Move photograph earlier" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Set as cover photograph" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Take a photo" })).toHaveLength(1);

    // In the strip a tap chooses the photograph instead of opening it.
    await userEvent.click(screen.getByRole("button", { name: "Choose photograph 2" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText(/Photograph 2 of 2/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Set as cover photograph" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Delete photograph" })).toBeEnabled();
  });

  it("fits a reference image inside the cover tile and adds photographs under Manage photos", async () => {
    renderGallery(baseItem, reference);
    const image = screen.getByRole("img", { name: /Reference image/i });
    expect(image).toHaveClass("object-contain");
    expect(image.parentElement).toHaveClass("bg-white", "min-[360px]:size-28");
    expect(screen.getByText("Reference image")).toBeVisible();
    expect(screen.queryByText("No photograph yet")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Take a photo" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Manage photos" }));
    expect(screen.getAllByRole("button", { name: "Take a photo" })).toHaveLength(1);
  });

  it("opens a reference image full size under its own name when the item has no photograph", async () => {
    // A viewer can open it too: it needs no write access.
    access.canWrite = false;
    renderGallery(baseItem, reference);
    const cover = screen.getByRole("button", { name: "Reference image: view full size" });
    expect(cover).toHaveClass("cursor-zoom-in");
    expect(cover.querySelector("img")).toHaveAttribute("src", reference.thumbnail_url);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(cover);
    const viewer = screen.getByRole("dialog", { name: "Reference image of Heavy drill" });
    const full = within(viewer).getByRole("img", { name: "Heavy drill reference image" });
    expect(full).toHaveAttribute("src", reference.url);
    expect(full).toHaveClass("object-contain", "bg-white");
    expect(within(viewer).getByText("Reference image")).toBeVisible();
    // It is one image, and it is never called a photograph.
    expect(viewer).not.toHaveTextContent(/photograph/i);
    expect(within(viewer).queryByRole("button", { name: /photograph/i })).not.toBeInTheDocument();

    await userEvent.click(within(viewer).getByRole("button", { name: "Close image viewer" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // With the keyboard: Enter opens it, Escape closes it, and the focus is back on the tile.
    cover.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Reference image of Heavy drill" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(cover).toHaveFocus();
  });

  it("opens an AI illustration the same way, without the white canvas", async () => {
    renderGallery(baseItem, { ...reference, id: "image-ai", source_type: "ai", label: "AI illustration" });
    await userEvent.click(screen.getByRole("button", { name: "AI illustration: view full size" }));
    const viewer = screen.getByRole("dialog", { name: "AI illustration of Heavy drill" });
    expect(within(viewer).getByRole("img", { name: "Heavy drill ai illustration" })).not.toHaveClass(
      "bg-white",
    );
  });

  it("shows the photograph, not the reference image, once the item has one", async () => {
    renderGallery({ ...baseItem, photos: [photo], primary_photo: photo }, reference);
    expect(screen.queryByRole("button", { name: /Reference image/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "View photograph 1" }));
    expect(screen.getByRole("dialog", { name: "Photographs of Heavy drill" })).toBeVisible();
  });
});
