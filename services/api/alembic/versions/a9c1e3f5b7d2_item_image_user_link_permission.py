"""allow user-link item image provenance

Revision ID: a9c1e3f5b7d2
Revises: e8a0c2d4f6b1
Create Date: 2026-11-29 13:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a9c1e3f5b7d2"
down_revision: str | None = "e8a0c2d4f6b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        "permission_basis IS NULL OR permission_basis in "
        "('public_web', 'configured_source_policy', 'provider_license', 'user_link')",
    )


def downgrade() -> None:
    user_link = op.get_bind().scalar(
        sa.text("select count(*) from item_images where permission_basis = 'user_link'")
    )
    if user_link:
        raise RuntimeError("Cannot downgrade while user-link reference-image rows exist.")
    op.drop_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        "permission_basis IS NULL OR permission_basis in "
        "('public_web', 'configured_source_policy', 'provider_license')",
    )
