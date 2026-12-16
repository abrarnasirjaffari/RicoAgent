import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import {
  createSupabaseUserSession,
  roleFromSupabaseUser,
  syncUserToDatabase,
} from "@/lib/auth/session-bridge";
import {
  clearLegacySupabaseCookies,
  setSupabaseSessionCookies,
} from "@/lib/auth/session-refresh";

export const dynamic = "force-dynamic";

function sanitizeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) {
    return "/desktop";
  }
  return raw;
}

/**
 * Completes Supabase Google OAuth PKCE exchange, syncs the Google user record into
 * Rico's users table, writes Rico's signed HttpOnly session + refresh cookies,
 * clears temporary sb-* cookies, and redirects to the desktop app.
 */
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const nextPath = sanitizeNextPath(request.nextUrl.searchParams.get("next"));
  const code = request.nextUrl.searchParams.get("code");
  const oauthError = request.nextUrl.searchParams.get("error_description") ||
    request.nextUrl.searchParams.get("error");

  if (oauthError) {
    const errUrl = new URL(nextPath, origin);
    errUrl.searchParams.set("authError", oauthError);
    return NextResponse.redirect(errUrl);
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

  if (!code || !isSupabaseConfigured() || !url || !anonKey) {
    const errUrl = new URL(nextPath, origin);
    errUrl.searchParams.set("authError", "missing_oauth_code");
    return NextResponse.redirect(errUrl);
  }

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll() {
        // Intentionally do not persist sb-* tokens to browser-accessible cookies;
        // Rico stores the session strictly inside HttpOnly signed bridge cookies.
      },
    },
  });

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error || !data?.user || !data?.session) {
    const errUrl = new URL(nextPath, origin);
    errUrl.searchParams.set(
      "authError",
      error?.message || "google_exchange_failed"
    );
    return NextResponse.redirect(errUrl);
  }

  const email = data.user.email || "";
  const fullName =
    (typeof data.user.user_metadata?.full_name === "string" &&
      data.user.user_metadata.full_name) ||
    (typeof data.user.user_metadata?.name === "string" &&
      data.user.user_metadata.name) ||
    (email ? email.split("@")[0] : "Rico User");

  const avatarUrl =
    (typeof data.user.user_metadata?.avatar_url === "string" &&
      data.user.user_metadata.avatar_url) ||
    (typeof data.user.user_metadata?.picture === "string" &&
      data.user.user_metadata.picture) ||
    undefined;

  const authUser = {
    id: data.user.id,
    email,
    fullName,
    avatarUrl,
    role: roleFromSupabaseUser(data.user),
  };

  await syncUserToDatabase(authUser);

  const liveSession = createSupabaseUserSession(authUser, data.session);
  const response = NextResponse.redirect(new URL(nextPath, origin));

  setSupabaseSessionCookies(response, liveSession, data.session.refresh_token);
  clearLegacySupabaseCookies(request, response);

  return response;
}
