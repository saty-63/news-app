export const metadata = {
  title: "Duniya Aaj Ki",
  description: "World news in Hinglish, summarized automatically",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
