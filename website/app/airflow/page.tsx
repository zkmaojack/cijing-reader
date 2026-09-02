import type { Metadata } from "next";
import AirflowClient from "./airflow-client";
import { airflowCopy } from "./airflow-copy";

export const dynamic = "force-static";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");
const siteOrigin = process.env.NEXT_PUBLIC_SITE_ORIGIN ?? "https://zkmaojack.github.io";
const pageUrl = `${siteOrigin}${basePath}/airflow/`;
const previewUrl = `${siteOrigin}${basePath}/flowlab-preview.png`;

export const metadata: Metadata = {
  title: "FlowLab 2D｜实时二维流体实验台",
  description: airflowCopy.zh.description,
  keywords: ["FlowLab 2D", "二维流体模拟", "格子玻尔兹曼", "D2Q9", "流体力学教育", "Windows"],
  alternates: { canonical: pageUrl },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    alternateLocale: "en_US",
    title: "FlowLab 2D｜看见流动，理解空气动力学",
    description: "实时绘制边界、切换流场视图，并在桌面端探索阻力、升力与雷诺数。",
    url: pageUrl,
    images: [{ url: previewUrl, alt: "FlowLab 2D 实时二维流体模拟界面" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "FlowLab 2D v0.1.1",
    description: "A real-time 2D flow laboratory, built for learning.",
    images: [previewUrl],
  },
};

export default function AirflowPage() {
  return <AirflowClient />;
}
