import type { Metadata, Viewport } from "next";
import { Figtree, JetBrains_Mono, Source_Serif_4 } from "next/font/google";

import { APPEARANCE_SCRIPT } from "@/lib/studio/appearance";
import { cn } from "@/lib/utils";

import "./globals.css";

const sans = Figtree({
	subsets: ["latin"],
	variable: "--font-sans-loaded",
	display: "swap",
	weight: ["400", "500", "600", "700", "800"],
	style: ["normal", "italic"],
});

const serif = Source_Serif_4({
	subsets: ["latin"],
	variable: "--font-serif-loaded",
	display: "swap",
	preload: false,
	weight: ["400", "500", "600", "700"],
	style: ["normal", "italic"],
});

const mono = JetBrains_Mono({
	subsets: ["latin"],
	variable: "--font-mono-loaded",
	display: "swap",
	preload: false,
	weight: ["400", "500", "700"],
	style: ["normal", "italic"],
});

export const metadata: Metadata = {
	title: "Recto",
	description: "A private writing studio — one document, four lenses.",
};

export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	viewportFit: "cover",
	interactiveWidget: "resizes-content",
};

export default function RootLayout({
	children,
}: Readonly<{
	children: React.ReactNode;
}>) {
	return (
		<html
			lang="en"
			className={cn(sans.variable, serif.variable, mono.variable)}
			suppressHydrationWarning
		>
			<head>
				{/* biome-ignore lint/security/noDangerouslySetInnerHtml: a blocking
				    inline script is the only way to beat the first paint; the content
				    is a build-time constant with no user input. */}
				<script dangerouslySetInnerHTML={{ __html: APPEARANCE_SCRIPT }} />
			</head>
			<body className="min-h-dvh antialiased">{children}</body>
		</html>
	);
}
