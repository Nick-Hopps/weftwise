import type { Metadata } from 'next';
import { Inter, JetBrains_Mono, Space_Grotesk } from 'next/font/google';
import './globals.css';
import './exploration.css';
import './workspace-tools.css';
import './motion.css';
import '@uiw/react-md-editor/markdown-editor.css';
import '@uiw/react-markdown-preview/markdown.css';
import 'katex/dist/katex.min.css';
import { Providers } from '@/components/providers';
import { getServerI18n, getServerLocale } from '@/lib/i18n/server';
import { getBodyFontSize, getReadingFont } from '@/server/db/repos/settings-repo';
import {
  BODY_FONT_SIZE_CSS_VARIABLE,
  bodyFontSizeCssValue,
} from '@/lib/body-font-size';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

// 标志与一级标题使用展示字体，正文使用独立的阅读字体。
const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-space-grotesk',
  display: 'swap',
  weight: ['500', '600', '700'],
});

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerI18n();
  return {
    title: {
      default: t('metadata.title'),
      template: '%s · weftwise',
    },
    description: t('metadata.description'),
  };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getServerLocale();
  const bodyFontSize = getBodyFontSize();
  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable} ${spaceGrotesk.variable}`}
      data-color-mode="light"
      data-reading-font={getReadingFont()}
      // globals.css 的 `html { scroll-behavior: smooth }` 需要显式声明，
      // 否则 Next 15 会警告将来不再自动在路由切换时临时关闭平滑滚动。
      data-scroll-behavior="smooth"
      style={{
        [BODY_FONT_SIZE_CSS_VARIABLE]: bodyFontSizeCssValue(bodyFontSize),
      } as React.CSSProperties}
    >
      <head>
        {/* Apply both Tailwind dark class and @uiw data-color-mode before first paint */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var d=JSON.parse(localStorage.getItem('ui-store'));var dark=!!(d&&d.state&&d.state.darkMode);document.documentElement.classList.toggle('dark',dark);document.documentElement.setAttribute('data-color-mode',dark?'dark':'light')}catch(e){document.documentElement.setAttribute('data-color-mode','light')}})()`,
          }}
        />
      </head>
      <body>
        <Providers initialLocale={locale}>{children}</Providers>
      </body>
    </html>
  );
}
