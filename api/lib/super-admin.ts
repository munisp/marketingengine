// Platform super admins (users.role = "admin") may approve their own work: social posts, proposals, campaign
// deployments, creatives, SEO, video, outbound messages and messaging campaigns/sequences. Workspace
// offboard/purge keeps the two-person rule. The database re-checks this itself (migration 0029 computes
// self_approved from users.role), so this function only decides whether the application refuses early.
export function isSuperAdmin(user: { role?: string | null } | null | undefined): boolean {
  return user?.role === "admin";
}

// True when `actorId` authored the item and is not allowed to approve it.
export function mustBeSomeoneElse(authorId: number | null | undefined, user: { id: number; role?: string | null }): boolean {
  return authorId === user.id && !isSuperAdmin(user);
}
