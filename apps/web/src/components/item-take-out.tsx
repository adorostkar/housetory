import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, getApiErrorMessage } from "@/lib/api";
import { useInvalidateInventory } from "@/lib/queries";
import { queryKeys } from "@/lib/query-keys";
import type { ItemDetail, ItemDetailResponse, ItemTakeOut } from "@/lib/types";
import { takeOutLabel } from "@/lib/utils";

type Action = { kind: "take"; quantity: number } | { kind: "back"; id: string }
  | { kind: "note"; id: string; whereabouts: string };

export function ItemTakeOutControls({ item, available, canWrite }: {
  item: ItemDetail;
  available: number;
  canWrite: boolean;
}) {
  const client = useQueryClient();
  const invalidate = useInvalidateInventory(["item", "items", "rooms", "containers", "loans", "stocktake", "overview", "search"]);
  const [quantity, setQuantity] = useState("1");
  const [editing, setEditing] = useState<ItemTakeOut | null>(null);
  const [note, setNote] = useState("");
  const change = useMutation({
    mutationFn: (action: Action) => {
      const path = `/items/${item.id}/take-outs`;
      if (action.kind === "take") return api.post<ItemDetailResponse>(path, { quantity: action.quantity });
      if (action.kind === "back") return api.delete<ItemDetailResponse>(`${path}/${action.id}`);
      return api.patch<ItemDetailResponse>(`${path}/${action.id}`, { whereabouts: action.whereabouts });
    },
    onSuccess: (data) => {
      client.setQueryData(queryKeys.item(data.item.id), data);
      setEditing(null);
      setQuantity("1");
      invalidate();
    },
    onError: (error) => { toast.error(getApiErrorMessage(error)); invalidate(); },
  });
  const entries = item.take_outs ?? [];
  const canTake = canWrite && !item.is_archived && available > 0;
  if (!canTake && !entries.length) return null;
  return (
    <div className="space-y-2 py-2">
      {entries.map((entry) => (
        <div key={entry.id} className="rounded-xl bg-secondary/60 px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="text-sm font-medium">{takeOutLabel(entry, item.quantity)}</p>
              {entry.whereabouts && <p className="text-xs text-muted-foreground">{entry.whereabouts}</p>}
            </div>
            {canWrite && (
              <Button size="sm" variant="outline" className="shrink-0" disabled={change.isPending}
                onClick={() => change.mutate({ kind: "back", id: entry.id })}>Put back</Button>
            )}
          </div>
          {canWrite && (editing?.id === entry.id ? (
            <form className="mt-1 flex flex-wrap items-center gap-2" onSubmit={(event) => {
              event.preventDefault();
              change.mutate({ kind: "note", id: entry.id, whereabouts: note.trim() });
            }}>
              <Input aria-label="Whereabouts" placeholder="e.g. in the garage" maxLength={160}
                autoFocus value={note} onChange={(event) => setNote(event.target.value)} />
              <Button size="sm" type="submit" disabled={change.isPending}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            </form>
          ) : (
            <Button size="sm" variant="link" className="px-0" disabled={change.isPending}
              onClick={() => { setEditing(entry); setNote(entry.whereabouts ?? ""); }}>
              {entry.whereabouts ? "Edit whereabouts" : "Add whereabouts"}
            </Button>
          ))}
        </div>
      ))}
      {canTake && (
        <form className="flex flex-wrap items-center justify-between gap-2" onSubmit={(event) => {
          event.preventDefault();
          change.mutate({ kind: "take", quantity: available > 1 ? Number(quantity) : 1 });
        }}>
          <span className="text-xs text-muted-foreground">
            {item.quantity > 1 ? `${available} available in the usual place` : "Keep its usual place while you use it."}
          </span>
          <span className="flex items-center gap-2">
            {available > 1 && <Input type="number" aria-label="Quantity to take out" required
              min={1} max={available} value={quantity} className="w-16"
              onChange={(event) => setQuantity(event.target.value)} />}
            <Button type="submit" size="sm" variant="outline" disabled={change.isPending}>Take out</Button>
          </span>
        </form>
      )}
    </div>
  );
}
