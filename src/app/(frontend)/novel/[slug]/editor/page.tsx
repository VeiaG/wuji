import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

type Args = {
  params: Promise<{ slug?: string }>
}

// Пошук і заміна по тексту розділів переїхали в адмінку (/admin/chapter-text) —
// тут лише перенаправлення для старих посилань. Доступ перевіряє сама admin-view.
export default async function EditorRedirect({ params }: Args) {
  const { slug = '' } = await params
  const payload = await getPayload({ config })
  const { docs } = await payload.find({
    collection: 'books',
    where: { slug: { equals: slug } },
    select: { slug: true },
    limit: 1,
    depth: 0,
    pagination: false,
  })
  const adminRoute = payload.config.routes.admin
  const book = docs[0]
  redirect(book ? `${adminRoute}/chapter-text?book=${book.id}` : `${adminRoute}/chapter-text`)
}
