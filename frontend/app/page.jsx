"use client";

import Link from "next/link";
import Logo from "@/components/Logo";
import { Card } from "@/components/ui";

const TOOLS = [
  {
    href: "/profiler/",
    title: "Data Profiler",
    desc: "Profile any Unity Catalog table against a target and export an ML-ready summary.",
    icon: "📊",
    ready: true,
  },
  {
    href: "/upload/",
    title: "Data Upload",
    desc: "Upload files directly to the workspace.default.data_upload volume and browse them in place.",
    icon: "⬆",
    ready: true,
  },
  {
    href: "/monitor/",
    title: "Model Monitor",
    desc: "Track production model performance, active runs, and output tables.",
    icon: "◷",
    ready: true,
  },
  {
    href: "/dashboards/",
    title: "Dashboards",
    desc: "Live insights from your model output tables, starting with demand forecasting.",
    icon: "▤",
    ready: true,
  },
];

export default function HomePage() {
  return (
    <div className="space-y-8">
      <div className="honeycomb relative overflow-hidden rounded-xl2 px-8 py-10 text-white">
        <div className="relative z-10 max-w-2xl">
          <Logo width={150} tagline={false} />
          <h1 className="mt-5 text-3xl font-extrabold tracking-tight lg:text-4xl">
            Home
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-white/70">
            A growing toolkit that runs natively on your Databricks workspace — profiling, upload,
            monitoring, and dashboards in one place.
          </p>
        </div>
      </div>

      <div>
        <h2 className="mb-4 text-lg font-bold tracking-tight">Active tools</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {TOOLS.map((t) => {
            const inner = (
              <Card className="h-full p-5 transition hover:-translate-y-0.5 hover:shadow-glow">
                <div className="flex items-start justify-between">
                  <span className="text-2xl">{t.icon}</span>
                </div>
                <h3 className="mt-3 font-bold text-ink">{t.title}</h3>
                <p className="mt-1 text-sm text-ink-muted">{t.desc}</p>
              </Card>
            );
            return (
              <Link key={t.title} href={t.href}>
                {inner}
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
