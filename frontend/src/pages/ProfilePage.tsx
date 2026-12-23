import React, { useEffect, useState } from "react";
import { KeyRound, Shield, User as UserIcon } from "lucide-react";
import { apiFetch } from "../api";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import type { User as UserType } from "../types";

interface AdminUserRow {
  id: number;
  username: string;
  role: "user" | "admin";
  display_name: string;
  created_at?: string;
  last_login_at?: string;
  kb_count: number;
  doc_count: number;
}

export default function ProfilePage() {
  const { user, setUser } = useAuth();
  const toast = useToast();

  const [displayName, setDisplayName] = useState(user?.display_name || "");
  const [email, setEmail] = useState(user?.email || "");
  const [bio, setBio] = useState(user?.bio || "");
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [savingPw, setSavingPw] = useState(false);

  const [adminUsers, setAdminUsers] = useState<AdminUserRow[]>([]);
  const [loadingAdmin, setLoadingAdmin] = useState(false);

  useEffect(() => {
    if (user) {
      setDisplayName(user.display_name || "");
      setEmail(user.email || "");
      setBio(user.bio || "");
      if (user.role === "admin") {
        void loadAdminUsers();
      }
    }
  }, [user?.id, user?.role]);

  async function loadAdminUsers() {
    setLoadingAdmin(true);
    try {
      const res = await apiFetch<{ items: AdminUserRow[] }>("/api/admin/users");
      setAdminUsers(res.items || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load users.");
    } finally {
      setLoadingAdmin(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const updated = await apiFetch<UserType>("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({
          display_name: displayName.trim(),
          email: email.trim(),
          bio: bio.trim(),
        }),
      });
      setUser(updated);
      toast.success("Profile updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Profile update failed.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setSavingPw(true);
    try {
      await apiFetch("/api/profile/password", {
        method: "POST",
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      setCurrentPassword("");
      setNewPassword("");
      toast.success("Password updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Password change failed.");
    } finally {
      setSavingPw(false);
    }
  }

  async function handleRoleChange(uid: number, role: "user" | "admin") {
    try {
      await apiFetch(`/api/admin/users/${uid}/role`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      toast.success(`Updated user #${uid} role to ${role}.`);
      await loadAdminUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Role update failed.");
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Profile</h1>
        <p className="text-sm text-[var(--text-muted)]">
          Manage your identity, password, and account metadata.
        </p>
      </div>

      {/* Account Info + Edit Profile */}
      <form onSubmit={handleSaveProfile} className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
          <div className="flex items-center gap-2">
            <UserIcon className="h-4 w-4 text-indigo-500" />
            <h2 className="text-sm font-semibold">Account Details</h2>
          </div>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <span>@{user?.name}</span>
            <span className="rounded bg-[var(--bg-soft)] px-2 py-0.5 font-medium uppercase">
              {user?.role}
            </span>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Display name
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={80}
              className="input-field"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={120}
              placeholder="name@example.com"
              className="input-field"
            />
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
            Bio / Role Notes
          </label>
          <textarea
            rows={3}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            maxLength={300}
            className="input-field"
          />
        </div>

        <div className="flex items-center justify-between pt-1 text-xs text-[var(--text-muted)]">
          <span>
            {user?.created_at ? `Created: ${user.created_at}` : ""}
            {user?.last_login_at ? ` · Last login: ${user.last_login_at}` : ""}
          </span>
          <button type="submit" disabled={savingProfile} className="btn-primary">
            {savingProfile ? "Saving..." : "Save Profile"}
          </button>
        </div>
      </form>

      {/* Change Password */}
      <form onSubmit={handleChangePassword} className="panel space-y-4 p-5">
        <div className="flex items-center gap-2 border-b border-[var(--border)] pb-3">
          <KeyRound className="h-4 w-4 text-indigo-500" />
          <h2 className="text-sm font-semibold">Change Password</h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Current password
            </label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="input-field"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              New password (min 6 characters)
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="input-field"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button type="submit" disabled={savingPw} className="btn-secondary">
            {savingPw ? "Updating..." : "Update Password"}
          </button>
        </div>
      </form>

      {/* Admin User Management */}
      {user?.role === "admin" && (
        <div className="panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-indigo-500" />
              <h2 className="text-sm font-semibold">User Role Management (Admin)</h2>
            </div>
            <span className="text-xs text-[var(--text-muted)]">
              {loadingAdmin ? "Loading..." : `${adminUsers.length} user(s)`}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg-soft)] text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-2.5">User</th>
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">KBs</th>
                  <th className="px-4 py-2.5">Docs</th>
                  <th className="px-4 py-2.5">Last Login</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {adminUsers.map((row) => (
                  <tr key={row.id}>
                    <td className="px-4 py-2.5">
                      <span className="font-medium">{row.display_name}</span>{" "}
                      <span className="text-[var(--text-muted)]">@{row.username}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <select
                        value={row.role}
                        onChange={(e) => void handleRoleChange(row.id, e.target.value as "user" | "admin")}
                        className="input-field w-28 py-1 text-xs"
                      >
                        <option value="user">user</option>
                        <option value="admin">admin</option>
                      </select>
                    </td>
                    <td className="px-4 py-2.5 font-mono">{row.kb_count}</td>
                    <td className="px-4 py-2.5 font-mono">{row.doc_count}</td>
                    <td className="px-4 py-2.5 text-[var(--text-muted)]">{row.last_login_at || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
