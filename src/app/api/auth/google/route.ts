import { NextRequest, NextResponse } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { isSupabaseConfigured } from "@/lib/supabase/client";

export const dynamic = "force-dynamic";

function sanitizeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) {
    return "/desktop";
  }
  return raw;
}

/**
 * Initiates Google OAuth (PKCE) through Supabase and redirects the browser to Google.
 */
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const nextPath = sanitizeNextPath(request.nextUrl.searchParams.get("next"));

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

  if (!isSupabaseConfigured() || !url || !anonKey) {
    const fallbackUrl = new URL("/desktop", origin);
    fallbackUrl.searchParams.set("authError", "google_not_configured");
    return NextResponse.redirect(fallbackUrl);
  }

  const pendingCookies: Array<{
    name: string;
    value: string;
    options: CookieOptions;
  }> = [];

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const item of cookiesToSet) {
          pendingCookies.push(item);
        }
      },
    },
  });

  const redirectTo = `${origin}/api/auth/google/callback?next=${encodeURIComponent(nextPath)}`;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo,
      queryParams: {
        prompt: "select_account",
      },
    },
  });

  if (error || !data?.url) {
    const errUrl = new URL("/desktop", origin);
    errUrl.searchParams.set("authError", error?.message || "oauth_start_failed");
    return NextResponse.redirect(errUrl);
  }

  const response = NextResponse.redirect(data.url);
  for (const cookie of pendingCookies) {
    response.cookies.set(cookie.name, cookie.value, {
      ...cookie.options,
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return response;
}
