"""Record items temporarily taken out of their usual place."""

import sqlalchemy as sa

from alembic import op

revision = "f8c2e4a6b0d1"
down_revision = "b0d2f4a6c8e3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "item_take_outs",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "item_id", sa.Uuid(), sa.ForeignKey("items.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("actor_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("actor_name", sa.String(120), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("whereabouts", sa.String(160)),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
    )
    op.create_index("ix_item_take_outs_item_id", "item_take_outs", ["item_id"])


def downgrade() -> None:
    op.drop_table("item_take_outs")
