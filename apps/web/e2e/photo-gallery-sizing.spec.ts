import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.resolve(here, "fixtures/photo-sizing");

function suffix() {
  return Date.now().toString().slice(-6);
}

async function property(client: APIRequestContext) {
  const response = await client.get("/api/v1/properties");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { items: Array<{ id: string }> };
  return body.items[0]!;
}

async function createRoom(
  client: APIRequestContext,
  name: string,
  propertyId: string,
) {
  const response = await client.post("/api/v1/rooms", {
    data: { name, property_id: propertyId },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string };
}

async function createItem(
  client: APIRequestContext,
  name: string,
  roomId: string,
) {
  const response = await client.post("/api/v1/items", {
    data: { name, room_id: roomId, quantity: 1 },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { item: { id: string } };
}

async function uploadPhoto(
  client: APIRequestContext,
  itemId: string,
  filename: string,
) {
  const buffer = await fs.readFile(path.join(fixtureDir, filename));
  const response = await client.post(`/api/v1/items/${itemId}/photos`, {
    multipart: {
      files: {
        name: filename,
        mimeType: "image/png",
        buffer,
      },
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

const photos = [
  { filename: "landscape-3x2.png", width: 900, height: 600, label: "landscape" },
  { filename: "portrait-2x3.png", width: 600, height: 900, label: "portrait" },
  { filename: "square-1x1.png", width: 700, height: 700, label: "square" },
];

const viewports = [
  { width: 390, height: 844 },
  { width: 869, height: 900 },
  { width: 1440, height: 1000 },
];

test("the cover stands beside the name and actual photos open with their complete aspect ratio", async ({
  page,
  request,
}) => {
  await fs.mkdir("../../docs/walkthrough/photo-sizing", { recursive: true });
  const id = suffix();
  const home = await property(request);
  const room = await createRoom(request, `Photo sizing room ${id}`, home.id);
  const itemName = `Photo sizing drill ${id}`;
  const item = await createItem(request, itemName, room.id);
  for (const photo of photos) {
    await uploadPhoto(request, item.item.id, photo.filename);
  }

  for (const viewport of viewports) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.goto(`/items/${item.item.id}`);
    await expect(
      page.getByRole("heading", { name: itemName, level: 1 }),
    ).toBeVisible();

    // One larger cover stands beside the name; the whole photograph opens full screen.
    const cover = page.getByTestId("item-cover");
    await expect(cover).toBeVisible();
    await expect(cover).toHaveAccessibleName(`View photograph 1 of ${photos.length}`);
    const coverBox = (await cover.boundingBox())!;
    const coverSize = viewport.width >= 640 ? 128 : 112;
    expect(Math.abs(coverBox.width - coverSize)).toBeLessThan(1.5);
    expect(Math.abs(coverBox.height - coverSize)).toBeLessThan(1.5);
    const titleBox = (await page
      .getByRole("heading", { name: itemName, level: 1 })
      .boundingBox())!;
    expect(titleBox.x).toBeGreaterThanOrEqual(coverBox.x + coverBox.width);
    expect(titleBox.y).toBeLessThan(coverBox.y + coverBox.height);
    // The other thumbnails wait behind "Manage photos".
    await expect(page.getByTestId("photo-strip")).toHaveCount(0);

    await cover.click();
    for (const [index, photo] of photos.entries()) {
      if (index > 0) await page.getByRole("button", { name: "Next photograph" }).click();
      const image = page.getByAltText(`${itemName} photograph ${index + 1}`);
      await expect
        .poll(async () =>
          image.evaluate((element) => {
            const img = element as HTMLImageElement;
            return img.complete ? img.naturalWidth : 0;
          }),
        )
        .toBe(photo.width);

      const metrics = await image.evaluate((element) => {
        const img = element as HTMLImageElement;
        const box = img.getBoundingClientRect();
        const style = window.getComputedStyle(img);
        return {
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          width: box.width,
          height: box.height,
          objectFit: style.objectFit,
        };
      });
      expect(metrics.objectFit).toBe("contain");
      expect(metrics.width).toBeLessThanOrEqual(viewport.width + 0.5);
      expect(metrics.height).toBeLessThanOrEqual(viewport.height + 0.5);
      expect(metrics.width / metrics.height).toBeCloseTo(
        metrics.naturalWidth / metrics.naturalHeight,
        1,
      );
      if (index === 0) {
        await page.screenshot({
          path: `../../docs/walkthrough/photo-sizing/gallery-${viewport.width}.png`,
          fullPage: false,
        });
      }
    }
    await page.getByRole("button", { name: "Close photograph viewer" }).click();

    // "Manage photos" shows every thumbnail and the add tile, in one row of small tiles.
    await page.getByRole("button", { name: "Manage photos" }).click();
    const strip = page.getByTestId("photo-strip");
    await expect(strip.getByRole("button", { name: /^Choose photograph \d/ })).toHaveCount(
      photos.length,
    );
    await expect(strip.getByRole("button", { name: "Take a photo" })).toHaveCount(1);
    const stripBox = (await strip.boundingBox())!;
    expect(stripBox.height).toBeLessThan(120);
  }
});

test("inventory grid and compact list fit complete actual photos without cropping", async ({
  page,
  request,
}) => {
  const id = suffix();
  const home = await property(request);
  const room = await createRoom(request, `Photo card room ${id}`, home.id);
  const itemName = `Photo card drill ${id}`;
  const item = await createItem(request, itemName, room.id);
  await uploadPhoto(request, item.item.id, "portrait-2x3.png");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/items");
  await page.getByRole("button", { name: "Card view" }).click();
  const card = page.locator(`a[href^="/items/${item.item.id}"]`).first();
  await expect(card).toBeVisible();
  const cardImage = card.locator("img").first();
  await expect(cardImage).toHaveClass(/object-contain/);
  await expect
    .poll(async () =>
      cardImage.evaluate((element) => {
        const img = element as HTMLImageElement;
        return img.complete ? img.naturalWidth : 0;
      }),
    )
    .toBeGreaterThan(0);
  const cardMetrics = await cardImage.evaluate((element) => {
    const img = element as HTMLImageElement;
    const box = img.getBoundingClientRect();
    return {
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      width: box.width,
      height: box.height,
    };
  });
  expect(cardMetrics.width / cardMetrics.height).toBeCloseTo(
    cardMetrics.naturalWidth / cardMetrics.naturalHeight,
    1,
  );
  await page.screenshot({
    path: "../../docs/walkthrough/photo-sizing/05-item-card-actual-photo.png",
    fullPage: false,
  });

  await page.getByRole("button", { name: "Compact list view" }).click();
  const row = page.locator(`a[href^="/items/${item.item.id}"]`).first();
  await expect(row).toBeVisible();
  const rowImage = row.locator("img").first();
  await expect(rowImage).toHaveClass(/object-contain/);
  await expect
    .poll(async () =>
      rowImage.evaluate((element) => {
        const img = element as HTMLImageElement;
        return img.complete ? img.naturalWidth : 0;
      }),
    )
    .toBeGreaterThan(0);
  const rowMetrics = await rowImage.evaluate((element) => {
    const img = element as HTMLImageElement;
    const box = img.getBoundingClientRect();
    return {
      width: box.width,
      height: box.height,
      objectFit: window.getComputedStyle(img).objectFit,
    };
  });
  expect(rowMetrics.objectFit).toBe("contain");
  expect(rowMetrics.width).toBeGreaterThan(0);
  expect(rowMetrics.height).toBeGreaterThan(0);
  await page.screenshot({
    path: "../../docs/walkthrough/photo-sizing/06-item-list-actual-photo.png",
    fullPage: false,
  });
});

test("reference and AI images stay inside the same cover tile and open full size", async ({
  page,
  request,
}) => {
  await fs.mkdir("../../docs/walkthrough/photo-sizing", { recursive: true });
  const id = suffix();
  const home = await property(request);
  const room = await createRoom(request, `Representative sizing room ${id}`, home.id);
  const itemName = `Reference sizing item ${id}`;
  const item = await createItem(request, itemName, room.id);
  const detailResponse = await request.get(`/api/v1/items/${item.item.id}`);
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()) as {
    item: Record<string, unknown>;
  };

  const variants = [
    {
      file: "landscape-3x2.png",
      width: 900,
      height: 600,
      label: "Reference image",
      sourceType: "reference",
      key: "reference-landscape",
      screenshot: "07-reference-landscape-desktop.png",
    },
    {
      file: "portrait-2x3.png",
      width: 600,
      height: 900,
      label: "Reference image",
      sourceType: "reference",
      key: "reference-portrait",
      screenshot: "08-reference-portrait-desktop.png",
    },
    {
      file: "square-1x1.png",
      width: 700,
      height: 700,
      label: "Reference image",
      sourceType: "reference",
      key: "reference-square",
      screenshot: "09-reference-square-desktop.png",
    },
    {
      file: "product-800-1x1.png",
      width: 800,
      height: 800,
      label: "Reference image",
      sourceType: "reference",
      key: "reference-product-800",
      screenshot: "11-reference-product-800-desktop.png",
    },
    {
      file: "portrait-2x3.png",
      width: 600,
      height: 900,
      label: "AI illustration",
      sourceType: "ai",
      key: "ai-portrait",
      screenshot: null,
    },
  ] as const;
  let representative: Record<string, unknown> | null = null;
  await page.route(
    new RegExp(`/api/v1/items/${item.item.id}(?:\\?.*)?$`),
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          ...detail,
          item: { ...detail.item, representative_image: representative },
        },
      });
    },
  );

  for (const variant of variants) {
    const fileBuffer = await fs.readFile(path.join(fixtureDir, variant.file));
    const dataUrl = `data:image/png;base64,${fileBuffer.toString("base64")}`;
    representative = {
      id: `representative-${variant.key}`,
      source_type: variant.sourceType,
      label: variant.label,
      status: "active",
      url: dataUrl,
      thumbnail_url: dataUrl,
      width: variant.width,
      height: variant.height,
      source_name: "Fixture public source",
      source_url: null,
      source_page_url: null,
      license_note: "Fixture provenance; no reuse permission asserted.",
      retrieved_at: "2026-01-01T00:00:00Z",
      exact_model_confirmed: false,
      model_label: null,
      provider_label: null,
      created_at: "2026-01-01T00:00:00Z",
    };

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/items/${item.item.id}`);
      await expect(
        page.getByRole("heading", { name: itemName, level: 1 }),
      ).toBeVisible();
      // The reference or AI image is the one tile beside the name.
      const frame = page.getByTestId("item-cover");
      const frameBox = await frame.boundingBox();
      expect(frameBox).not.toBeNull();
      expect(
        Math.abs((frameBox?.height ?? 0) - (viewport.width >= 640 ? 128 : 112)),
      ).toBeLessThan(1.5);

      const image = page.getByAltText(`${itemName} ${variant.label.toLowerCase()}`);
      await expect
        .poll(async () =>
          image.evaluate((element) => {
            const img = element as HTMLImageElement;
            return img.complete ? img.naturalWidth : 0;
          }),
        )
        .toBeGreaterThan(0);
      const metrics = await image.evaluate((element) => {
        const img = element as HTMLImageElement;
        const box = img.getBoundingClientRect();
        return {
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          width: box.width,
          height: box.height,
          objectFit: window.getComputedStyle(img).objectFit,
        };
      });
      expect(metrics.objectFit).toBe("contain");
      expect(metrics.width).toBeLessThanOrEqual((frameBox?.width ?? 0) + 0.5);
      expect(metrics.height).toBeLessThanOrEqual((frameBox?.height ?? 0) + 0.5);
      expect(metrics.width / metrics.height).toBeCloseTo(
        metrics.naturalWidth / metrics.naturalHeight,
        1,
      );
      if (viewport.width === 1440 && variant.screenshot) {
        await page.screenshot({
          path: `../../docs/walkthrough/photo-sizing/${variant.screenshot}`,
          fullPage: false,
        });
      }
      if (viewport.width === 390 && variant.key === "ai-portrait") {
        await page.screenshot({
          path: "../../docs/walkthrough/photo-sizing/10-ai-portrait-mobile.png",
          fullPage: false,
        });
      }

      // Without a photograph, the tile opens this image full size, under its own name.
      await expect(frame).toHaveAccessibleName(`${variant.label}: view full size`);
      await frame.click();
      const viewer = page.getByRole("dialog", { name: `${variant.label} of ${itemName}` });
      await expect(viewer).toBeVisible();
      await expect(viewer.getByText(/photograph/i)).toHaveCount(0);
      const full = viewer.getByAltText(`${itemName} ${variant.label.toLowerCase()}`);
      await expect
        .poll(async () =>
          full.evaluate((element) => {
            const img = element as HTMLImageElement;
            return img.complete ? img.naturalWidth : 0;
          }),
        )
        .toBe(variant.width);
      const fullMetrics = await full.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return {
          width: box.width,
          height: box.height,
          objectFit: window.getComputedStyle(element).objectFit,
        };
      });
      expect(fullMetrics.objectFit).toBe("contain");
      // Larger than the tile, inside the screen, in its own shape.
      expect(fullMetrics.width).toBeGreaterThan(frameBox?.width ?? 0);
      expect(fullMetrics.width).toBeLessThanOrEqual(viewport.width + 0.5);
      expect(fullMetrics.height).toBeLessThanOrEqual(viewport.height + 0.5);
      expect(fullMetrics.width / fullMetrics.height).toBeCloseTo(
        variant.width / variant.height,
        1,
      );
      await viewer.getByRole("button", { name: "Close image viewer" }).click();
      await expect(viewer).toHaveCount(0);
    }
  }
});
