"use client";

export const dynamic = "force-dynamic";

import React from "react";
import { useRouter } from "next/navigation";
import { DesktopGoogleSignup } from "@/components/desktop/DesktopGoogleSignup";

export default function DesktopSignupPage() {
  const router = useRouter();

  return (
    <DesktopGoogleSignup
      onSignedIn={() => {
        router.push("/desktop");
      }}
    />
  );
}
