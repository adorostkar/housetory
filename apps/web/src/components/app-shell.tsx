import { ClipboardCheck, Maximize2, Minimize2, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Link, Routes, useLocation, useNavigate, type Location } from "react-router-dom";

import { AccountMenu } from "@/components/account-menu";
import { AddItemsProvider, useAddItems } from "@/components/add-items";
import { BrandMark } from "@/components/brand-mark";
import { HouseholdSwitcher } from "@/components/household-switcher";
import { OfflineBanner, OfflineBoundary } from "@/components/offline-banner";
import { PageFallback } from "@/components/page-fallback";
import { QuickSearch } from "@/components/quick-search";
import { BarEditorBoundary } from "@/components/shell/bar-editor";
import { BottomBar } from "@/components/shell/bottom-bar";
import { RoomRail, SidebarNav, useRailModel } from "@/components/shell/room-rail";
import { ShellProvider } from "@/components/shell/shell-context";
import { toast } from "sonner";
import { useKeepFocusedFieldVisible } from "@/hooks/use-keep-focused-field-visible";
import { useKeyboardInset } from "@/hooks/use-keyboard-inset";
import { isTextEntry, useSoftwareKeyboardOpen } from "@/hooks/use-software-keyboard-open";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useOfflineStatus } from "@/lib/offline/controller";
import { useCanWrite, useIsWriter, usePendingActions, useReviewSummary } from "@/lib/queries";
import { useReplayLocalReviewDrafts } from "@/lib/review-drafts";
import { SearchSessionProvider } from "@/lib/search-session";
import { AssistantConversationProvider } from "@/lib/assistant-conversation";
import { useAssistantDocuments } from "@/lib/assistant-documents";
import {
  ASSISTANT_TASK_COMPLETED_EVENT,
  type AssistantTaskCompletion,
} from "@/lib/assistant-task-events";
import { readOrigin } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const AssistantPage = lazy(() =>
  import("@/pages/assistant-page").then((module) => ({ default: module.AssistantPage })),
);

// Phone bar: 48 px field, 8 px above, and the safe area (at least 8 px) below.
const BAR_HEIGHT = "calc(3.5rem + max(0.5rem, env(safe-area-inset-bottom, 0px)))";
// Desktop bar: 48 px field, 12 px above, 16 px below and the 1 px line.
const DESKTOP_BAR_HEIGHT = "4.8125rem";

const notifiedTaskKeys = new Set<string>();

interface ShellRoutes {
  /** The route table of every page in the shell. */
  routes: React.ReactNode;
  /** The item routes, drawn in the side panel on a wide screen. */
  panelRoutes: React.ReactNode;
}

export function AppShell(props: ShellRoutes) {
  return (
    <SearchSessionProvider>
      <AssistantConversationProvider>
        <AddItemsProvider>
          <AppShellLayout {...props} />
        </AddItemsProvider>
      </AssistantConversationProvider>
    </SearchSessionProvider>
  );
}

const ITEM_PATH = /^\/items\/[^/]+(?:\/edit)?$/;
const PANEL_WIDTH = "min(30rem, 40vw)";
const ASSISTANT_WIDTH = "clamp(24rem, 32vw, 30rem)";

/**
 * On a wide screen an item opens beside the page it was opened from. This is that
 * page: the item's recorded origin, or the item list.
 */
function pageBehindItem(location: Location): Location {
  const origin = readOrigin(new URLSearchParams(location.search))?.path ?? "/items";
  const url = new URL(origin, "http://housetory.invalid");
  // An item opened from another item keeps the list behind it, not a second item.
  const pathname = ITEM_PATH.test(url.pathname) ? "/items" : url.pathname;
  return {
    ...location,
    pathname,
    search: pathname === url.pathname ? url.search : "",
    hash: "",
    key: `behind:${pathname}`,
  };
}

function AppShellLayout({ routes, panelRoutes }: ShellRoutes) {
  const location = useLocation();
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const writer = useIsWriter();
  const { online } = useOfflineStatus();
  const reviewSummary = useReviewSummary();
  const softwareKeyboardOpen = useSoftwareKeyboardOpen();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantHeader, setAssistantHeader] = useState<HTMLDivElement | null>(null);
  const [assistantRequest, setAssistantRequest] = useState<{
    id: string;
    text: string;
    file?: File;
    capture?: { kind: "items" | "document" | "photo" | "action"; id: string };
  } | null>(null);
  const assistantTrigger = useRef<HTMLElement | null>(null);
  const assistantHeading = useRef<HTMLHeadingElement | null>(null);
  const restoreAssistantFocus = useRef(false);
  const assistantOpenedAt = useRef(0);
  const { openAddItems } = useAddItems();
  const { select: selectDocument, selectImport, selectPhoto, pendingReviews } = useAssistantDocuments();
  // Captures handed straight to the inline review need no separate "ready" toast.
  const handedToReview = useRef(new Set<string>());
  const pendingActions = usePendingActions();
  const reviewCount = (reviewSummary.data?.pending_count ?? 0) + pendingReviews.length
    + (pendingActions.data?.total ?? 0);
  const desktop = useMediaQuery("(min-width: 1024px)");
  const wide = useMediaQuery("(min-width: 1200px)");
  const itemPanel = wide && ITEM_PATH.test(location.pathname);
  const mainLocation = itemPanel ? pageBehindItem(location) : location;
  const [railAsked, setRailAsked] = useState(false);
  // The button that opened the rooms. Focus goes back to it when they close.
  const railOpener = useRef<HTMLElement | null>(null);
  const setRailOpen = useCallback((open: boolean, opener?: HTMLElement) => {
    if (open) railOpener.current = opener ?? null;
    setRailAsked(open);
  }, []);
  const [assistantTall, setAssistantTall] = useState(false);
  const assistantWidth = desktop && assistantOpen
    ? assistantTall ? "min(44rem, 45vw, 100vw - 600px)" : ASSISTANT_WIDTH
    : "0px";
  // A text field of the page itself has focus (not the bar's field, not the bar editor).
  const [pageFieldFocused, setPageFieldFocused] = useState(false);
  const [barEditing, setBarEditing] = useState(false);
  // The keyboard is open for a field on the page, not for the bar. The bar steps
  // aside so the field and its Save button have the room, as a tab bar would.
  // This asks which field has focus now. "The bar lost focus" is not enough: on a
  // phone a tap on a button of the bar takes focus from its field while the
  // keyboard is still up, and the bar must not vanish under that tap.
  const typingOnPage = softwareKeyboardOpen && pageFieldFocused && !barEditing;
  useEffect(() => {
    const update = () => {
      const field = document.activeElement;
      setPageFieldFocused(isTextEntry(field) && !field?.closest("[data-always-on-screen]"));
    };
    update();
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);
  const rail = useRailModel();
  useKeyboardInset();
  // Corrections of an earlier visit that the server never confirmed are sent again.
  useReplayLocalReviewDrafts();
  useKeepFocusedFieldVisible(softwareKeyboardOpen);
  useEffect(() => {
    // Things fixed to the bottom of the screen (bulk bars, save bars) sit above the bar.
    const root = document.documentElement;
    root.style.setProperty(
      "--shell-bar-height",
      desktop ? DESKTOP_BAR_HEIGHT : typingOnPage ? "0px" : BAR_HEIGHT,
    );
    return () => {
      root.style.removeProperty("--shell-bar-height");
    };
  }, [desktop, typingOnPage]);
  const closeAssistant = useCallback(() => {
    restoreAssistantFocus.current = true;
    setAssistantOpen(false);
    if (location.hash === "#assistant") {
      navigate(
        {
          pathname: location.pathname,
          search: location.search,
          hash: "",
        },
        { replace: true },
      );
    }
  }, [location.hash, location.pathname, location.search, navigate]);
  const openTaskReview = useCallback((task: AssistantTaskCompletion) => {
    if (task.kind === "document") selectDocument(task.id);
    else if (task.kind === "photo") selectPhoto(task.id);
    else selectImport(task.id);
    setAssistantRequest({
      id: crypto.randomUUID(), text: "",
      capture: { kind: task.kind === "import" ? "items" : task.kind, id: task.id },
    });
    restoreAssistantFocus.current = true;
    assistantTrigger.current = document.querySelector<HTMLButtonElement>('button[title="Open assistant"]');
    if (location.hash === "#assistant") {
      setAssistantOpen(true);
    } else {
      navigate({
        pathname: location.pathname,
        search: location.search,
        hash: "#assistant",
      });
    }
  }, [location.hash, location.pathname, location.search, navigate, selectDocument, selectImport, selectPhoto]);
  useEffect(() => {
    if (location.hash !== "#assistant") return;
    const state: unknown = location.state;
    if (!state || typeof state !== "object" || !("assistantCapture" in state)) return;
    const capture = state.assistantCapture;
    if (!capture || typeof capture !== "object" || !("id" in capture) || typeof capture.id !== "string"
      || !("kind" in capture)) return;
    if (capture.kind !== "items" && capture.kind !== "document" && capture.kind !== "photo"
      && capture.kind !== "action") return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      assistantTrigger.current = document.activeElement;
      restoreAssistantFocus.current = true;
    }
    if ("fresh" in capture && capture.fresh === true) handedToReview.current.add(capture.id);
    setAssistantRequest({ id: location.key, text: "", capture: { id: capture.id, kind: capture.kind } });
  }, [location.hash, location.key, location.state]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        const inputs = Array.from(
          document.querySelectorAll<HTMLInputElement>(
            '[data-quick-search-input="true"]',
          ),
        );
        const input = inputs.find(
          (candidate) =>
            candidate.getClientRects().length > 0 &&
            window.getComputedStyle(candidate).visibility !== "hidden",
        );
        if (input) {
          input.focus();
          input.select();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [mainLocation.pathname]);

  useLayoutEffect(() => {
    restoreAssistantFocus.current = false;
    setAssistantOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (location.hash !== "#assistant") {
      setAssistantOpen(false);
      if (restoreAssistantFocus.current) {
        window.requestAnimationFrame(() => {
          if (window.location.hash !== "#assistant") {
            // No scrolling for this focus. A control in the sticky header is always on
            // screen, yet it sits inside the page's scroll padding, so the browser
            // would move the page to make room for it.
            assistantTrigger.current?.focus({ preventScroll: true });
            restoreAssistantFocus.current = false;
          }
        });
      }
      return;
    }

    setAssistantOpen(true);
    const params = new URLSearchParams(location.search);
    if (params.get("__assistant_legacy") !== "1") return;
    const text = params.get("q")?.trim() ?? "";
    if (text) setAssistantRequest({ id: crypto.randomUUID(), text });
    params.delete("__assistant_legacy");
    params.delete("q");
    params.delete("ask");
    params.delete("r");
    navigate(
      {
        pathname: location.pathname,
        search: params.size ? `?${params.toString()}` : "",
        hash: location.hash,
      },
      { replace: true },
    );
  }, [location.hash, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (assistantOpen) assistantOpenedAt.current = performance.now();
  }, [assistantOpen]);

  useEffect(() => {
    if (!assistantOpen) return;
    const documentMatch = location.pathname.match(/^\/documents\/([^/]+)$/);
    if (documentMatch?.[1]) selectDocument(documentMatch[1]);
  }, [assistantOpen, location.pathname, selectDocument]);

  useEffect(() => {
    const onTaskCompleted = (event: Event) => {
      const task = (event as CustomEvent<AssistantTaskCompletion>).detail;
      if (!task?.id || !task.title || !task.description) return;
      const key = `${task.householdId}:${task.kind}:${task.id}:${task.generation}`;
      if (notifiedTaskKeys.has(key)) return;
      notifiedTaskKeys.add(key);
      try {
        if (window.sessionStorage.getItem(`housetory-assistant-task:${key}`)) return;
        window.sessionStorage.setItem(`housetory-assistant-task:${key}`, "shown");
      } catch {
        // The in-memory key still prevents repeat toasts in this page session.
      }
      if (handedToReview.current.delete(task.id)) return;
      toast.success(task.title, {
        id: key,
        description: task.description,
        action: {
          label: "Review",
          onClick: () => openTaskReview(task),
        },
      });
    };
    window.addEventListener(ASSISTANT_TASK_COMPLETED_EVENT, onTaskCompleted);
    return () => window.removeEventListener(ASSISTANT_TASK_COMPLETED_EVENT, onTaskCompleted);
  }, [openTaskReview]);

  const assistantNeedsConnection = () => {
    if (online) return false;
    toast.info("The assistant needs a connection", {
      id: "assistant-offline",
      description: "You can still search your offline copy here.",
    });
    return true;
  };

  const openAssistant = (text: string, trigger: HTMLElement, file?: File) => {
    if (assistantNeedsConnection()) return;
    restoreAssistantFocus.current = true;
    assistantTrigger.current = trigger;
    setAssistantRequest({ id: crypto.randomUUID(), text, ...(file ? { file } : {}) });
    if (location.hash !== "#assistant") {
      navigate({
        pathname: location.pathname,
        search: location.search,
        hash: "#assistant",
      });
    }
  };

  const openAssistantPanel = (trigger: HTMLElement) => {
    if (assistantNeedsConnection()) return;
    restoreAssistantFocus.current = true;
    assistantTrigger.current = trigger;
    if (location.hash !== "#assistant") {
      navigate({
        pathname: location.pathname,
        search: location.search,
        hash: "#assistant",
      });
    }
  };

  const compact = !desktop;
  // On a phone the rooms lie over the page. The bar button or the page title opens them,
  // and they go away again after one choice, so the page always has its full width.
  const railOpen = compact && railAsked;
  useEffect(() => {
    // Back, or any other way to another page, closes them too.
    setRailOpen(false);
  }, [location.pathname, setRailOpen]);
  useEffect(() => {
    if (!compact) setRailOpen(false);
  }, [compact, setRailOpen]);
  // The assistant has its own message field. Hide the bar on phones and when
  // the open item would cover it beside the assistant.
  // A value being changed through the bar takes the bar's place until it is saved.
  const showBar = !barEditing && !(compact && (assistantOpen || typingOnPage))
    && !(itemPanel && assistantOpen);
  const railBottom = `calc(${showBar || barEditing ? "var(--shell-bar-height, 0px)" : "0px"} + var(--keyboard-inset, 0px))`;

  return (
    <ShellProvider value={{ compact, railOpen, setRailOpen }}>
    <div className="min-h-dvh lg:grid lg:grid-cols-[264px_minmax(0,1fr)]">
      <aside data-always-on-screen className="sticky top-0 hidden h-dvh flex-col border-r border-border/60 bg-background/35 px-4 py-6 lg:flex">
        <div className="flex items-center px-2">
          <Link to="/items" aria-label="Housetory, all items" className="coarse:flex coarse:min-h-11 coarse:items-center">
            <BrandMark />
          </Link>
        </div>

        <HouseholdSwitcher />

        <SidebarNav model={rail} />

        <div className="mt-3 shrink-0">
          <AccountMenu />
        </div>
      </aside>

      <DialogPrimitive.Root open={railOpen} onOpenChange={(open) => setRailOpen(open)}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--shadow-color)/0.38)] data-[state=open]:animate-fade-in" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              // The dialog has no trigger of its own, so it would leave focus on the page
              // body. A button of a page that was left is gone; then nothing is focused.
              event.preventDefault();
              if (railOpener.current?.isConnected) railOpener.current.focus({ preventScroll: true });
            }}
            className="fixed left-0 top-0 z-50 bg-background shadow-xl outline-none data-[state=open]:animate-rail-in"
            style={{ bottom: railBottom }}
          >
            <DialogPrimitive.Title className="sr-only">Rooms</DialogPrimitive.Title>
            <RoomRail model={rail} className="h-full" onNavigate={() => setRailOpen(false)} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <div
        className="flex min-h-dvh min-w-0 flex-col"
        style={{ paddingRight: itemPanel ? `max(${PANEL_WIDTH}, ${assistantWidth})` : assistantWidth }}
      >
        <BarEditorBoundary
          onActiveChange={setBarEditing}
          resetKey={mainLocation.pathname}
          editorClassName={cn(
            "z-[45]",
            compact
              ? "fixed inset-x-0 bottom-[var(--keyboard-inset,0px)] px-2 pt-2"
              : "sticky bottom-[var(--keyboard-inset,0px)] px-12 pb-4 pt-3",
            compact && (softwareKeyboardOpen ? "pb-2" : "pb-[max(0.5rem,env(safe-area-inset-bottom))]"),
          )}
        >
        <main
          className={cn(
            "mx-auto w-full max-w-[1320px] flex-1 px-4 sm:px-8",
            desktop && assistantOpen ? "lg:px-5" : "lg:px-12",
            "pb-[calc(var(--shell-bar-height,0px)+1.5rem)] pt-[max(1rem,env(safe-area-inset-top))] lg:pb-10 lg:pt-8",
          )}
        >
          <OfflineBanner />
          {!writer && (
            <div className="mb-5 rounded-xl border border-brass/25 bg-brass-soft/40 px-4 py-3 text-2xs leading-relaxed text-muted-foreground">
              <span className="font-medium text-brass">Viewer access.</span> You
              can browse and search this household. Inventory changes, scans,
              imports and settings are disabled; ask an owner if you need member
              access.
            </div>
          )}
          <div
            key={mainLocation.pathname}
            className="animate-fade-in"
          >
            <Suspense fallback={<PageFallback />}>
              <OfflineBoundary pathname={mainLocation.pathname}>
                <Routes location={mainLocation}>{routes}</Routes>
              </OfflineBoundary>
            </Suspense>
          </div>
        </main>

        {/* Hidden, not removed, so focus can return to the button that opened the assistant. */}
        <BottomBar
            hidden={!showBar}
            compact={compact}
            besideAssistant={desktop && assistantOpen}
            railOpen={railOpen}
            onToggleRail={(trigger) => setRailOpen(!railOpen, trigger)}
            canAdd={canWrite}
            onAdd={(trigger) => openAddItems(undefined, trigger)}
            keyboardOpen={softwareKeyboardOpen}
          >
            {({ onFocusChange }) => (
              <QuickSearch
                variant="top"
                placement="bottom"
                compact={compact}
                onFocusChange={onFocusChange}
                className="w-full"
                onAsk={(query, trigger) => openAssistant(query, trigger)}
                onAttach={canWrite ? (file, trigger, query) => openAssistant(query, trigger, file) : undefined}
                onOpenAssistant={openAssistantPanel}
                reviewCount={reviewCount}
              />
            )}
        </BottomBar>
        </BarEditorBoundary>
      </div>
      {itemPanel && (
        <aside
          aria-label="Item"
          data-testid="item-panel"
          // With a touch keyboard open (a tablet held sideways) the panel ends where the
          // keyboard begins. Its top stays where it is: a panel that followed the visible
          // part down the page would carry the focused field away from it again.
          // The Save bar of a form stands 2.5rem above the lower edge and is some 73 px
          // high. A field that gets the focus stops above it (scroll-pb-32).
          className="fixed right-0 top-0 z-30 h-[calc(var(--visual-viewport-top,0px)+var(--visual-viewport-height,100dvh))] overflow-y-auto overscroll-contain scroll-pb-32 scroll-pt-4 border-l border-border/70 bg-background px-6 pb-10 pt-6 [[data-keyboard]_&]:scroll-pb-0 [[data-keyboard]_&]:pb-2"
          // The bar does not reach under the panel, so nothing in it needs to clear the bar.
          style={{
            right: assistantWidth,
            width: `min(${PANEL_WIDTH}, 100vw - 264px - ${assistantWidth})`,
            "--shell-bar-height": "0px",
          } as React.CSSProperties}
        >
          <div key={location.pathname} className="animate-fade-in">
            <Suspense fallback={<PageFallback />}>
              <OfflineBoundary pathname={location.pathname}>
                <Routes>{panelRoutes}</Routes>
              </OfflineBoundary>
            </Suspense>
          </div>
        </aside>
      )}
      <DialogPrimitive.Root open={assistantOpen} modal={!desktop} onOpenChange={(open) => { if (!open) closeAssistant(); }}>
        <DialogPrimitive.Portal>
          {!desktop && (
            <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--shadow-color)/0.38)] data-[state=open]:animate-fade-in" />
          )}
        <DialogPrimitive.Content
          aria-labelledby="assistant-panel-title"
          aria-describedby={undefined}
          data-testid="assistant-panel"
          data-tall={assistantTall || softwareKeyboardOpen}
          style={{ width: desktop ? assistantWidth : undefined }}
          onOpenAutoFocus={(event) => { event.preventDefault(); assistantHeading.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={(event) => { event.preventDefault(); }}
          onEscapeKeyDown={(event) => {
            // Escape closes the innermost open thing first: the editor of a review
            // value at the foot of the assistant, then the assistant.
            if (document.activeElement?.closest('[data-testid="bar-editor"]')) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            // Desktop: the box stays open while the page is used. Phone: the tap that
            // opened the sheet can be followed by a second, late event above the sheet.
            // That must not close it again at once.
            if (desktop || performance.now() - assistantOpenedAt.current < 600) event.preventDefault();
          }}
          className={cn(
            "fixed z-50 flex min-h-0 flex-col overflow-hidden bg-popover text-popover-foreground shadow-lift outline-none",
            // Phone: a sheet from the bottom that can go to full height. It stays above the keyboard.
            "inset-x-0 bottom-[var(--keyboard-inset,0px)] rounded-t-3xl border-t border-border/80 max-lg:data-[state=open]:animate-sheet-up",
            // With the keyboard open the sheet fills what can be seen, so its header and
            // Close stay on the screen. On iOS that part can start below the page's top.
            softwareKeyboardOpen
              ? "top-[var(--visual-viewport-top,0px)] max-lg:rounded-t-none"
              : assistantTall ? "top-0 max-lg:rounded-t-none" : "top-[max(14dvh,env(safe-area-inset-top))]",
            "lg:left-auto lg:right-0 lg:top-[var(--visual-viewport-top,0px)] lg:rounded-none lg:border-l lg:border-t-0 lg:shadow-none lg:data-[state=open]:animate-fade-in",
          )}
        >
          {/* A strip of some 70 px (a phone held sideways, keyboard open) has no room for
              this row. Where the strip is wide, Close stands beside the message field. */}
          <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-4 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] lg:pt-3 [[data-keyboard-tiny]:not([data-keyboard-side])_&]:hidden [[data-keyboard-side]_&]:absolute [[data-keyboard-side]_&]:inset-y-0 [[data-keyboard-side]_&]:left-[max(0.25rem,env(safe-area-inset-left))] [[data-keyboard-side]_&]:z-10 [[data-keyboard-side]_&]:border-0 [[data-keyboard-side]_&]:p-0">
            <DialogPrimitive.Title asChild><h2
              id="assistant-panel-title"
              ref={assistantHeading}
              tabIndex={-1}
              className="sr-only"
            >
              Assistant
            </h2></DialogPrimitive.Title>
            <div ref={setAssistantHeader} className="min-w-0 flex-1 [[data-keyboard-side]_&]:hidden" />
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setAssistantTall((tall) => !tall)}
                aria-pressed={assistantTall}
                aria-label={assistantTall ? "Make the assistant smaller" : desktop ? "Make the assistant wider" : "Make the assistant full height"}
                title={assistantTall ? "Smaller" : desktop ? "Wider" : "Full height"}
                // On the narrowest phones the row has no room for it; the other buttons would wrap.
                className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary focus-visible:outline focus-visible:outline-2 max-[379px]:hidden [[data-keyboard-side]_&]:hidden"
              >
                {assistantTall ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
              </button>
              <Link to="/review" aria-label="Review queue" title="Review queue"
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-secondary focus-visible:outline focus-visible:outline-2 [[data-keyboard-side]_&]:hidden">
                <ClipboardCheck className="size-4" />
              </Link>
              <button
                type="button"
                onClick={closeAssistant}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary focus-visible:outline focus-visible:outline-2"
                aria-label="Close assistant"
              >
                <X className="size-5" />
              </button>
            </div>
          </div>
          {/* A phone held sideways with the keyboard open: every point of height goes to the message field. */}
          <div className="min-h-0 flex-1 px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 [[data-keyboard-tiny]_&]:pb-1 [[data-keyboard-tiny]_&]:pt-0 [[data-keyboard-side]_&]:pl-[calc(3.25rem+env(safe-area-inset-left))]">
            {/* A review shown in the assistant edits its values in a bar at the foot of this surface. */}
            <BarEditorBoundary editorClassName="absolute inset-x-0 bottom-0 z-10 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 lg:rounded-b-2xl">
            <Suspense fallback={<PageFallback />}>
              <AssistantPage
                embedded
                headerContainer={assistantHeader}
                initialRequest={assistantRequest}
                onInitialRequestHandled={(id) => {
                  setAssistantRequest((current) => current?.id === id ? null : current);
                }}
              />
            </Suspense>
            </BarEditorBoundary>
          </div>
        </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
    </ShellProvider>
  );
}
