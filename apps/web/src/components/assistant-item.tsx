import { MapPin } from "lucide-react";
import { Link } from "react-router-dom";

import type { ItemWhereabouts } from "@/lib/assistant-tools";
import { withHousehold } from "@/lib/household-links";

export function AssistantItem({ id, name, householdId, where }: {
  id: string;
  name: string;
  householdId?: string | null;
  where?: ItemWhereabouts;
}) {
  const box = where?.with_container;
  const quantity = (count: number) => where && where.owned_quantity > 1 ? `${count} × ` : "";
  const linkClass = "inline-flex min-h-11 items-center font-medium underline underline-offset-4";
  return (
    <div className="rounded-xl border border-border/70 bg-secondary/30 px-3 pt-3 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">{name}</p>
      {where && (
        <div className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <MapPin className="mt-0.5 size-3.5 shrink-0" />
          <div>
            {box && <p>{quantity(box.quantity)}{box.whereabouts
              ? `${box.whereabouts} → ${box.name}` : `With ${box.name}, taken out by ${box.actor_name}`}</p>}
            {where.take_outs?.map((entry, index) => (
              <p key={index}>{quantity(entry.quantity)}{entry.whereabouts || `Taken out by ${entry.actor_name}`}</p>
            ))}
            {where.loans?.length ? where.loans.map((loan, index) => (
              <p key={index}>{quantity(loan.outstanding_quantity)}On loan to {loan.borrower_name}</p>
            )) : where.on_loan_quantity > 0 && <p>{quantity(where.on_loan_quantity)}On loan</p>}
            {where.at_home_quantity > 0 && <p>{quantity(where.at_home_quantity)}{where.home_path || "No place recorded"}</p>}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-x-5 text-xs">
        <Link className={linkClass} to={withHousehold(`/items/${id}`, householdId)}>View item</Link>
        {box && <Link className={linkClass} to={withHousehold(`/items/${box.item_id}`, householdId)}>
          View {box.name.toLocaleLowerCase()}
        </Link>}
      </div>
    </div>
  );
}
