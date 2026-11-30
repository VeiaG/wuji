import type React from 'react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ChevronLeft } from 'lucide-react'
import { queryTranslatedBooks, queryUserBySlug } from '@/queries'
import { BookCard } from '@/components/BookCard'
import { CoverGrid, Tile } from '@/components/bento'
import CollectionPagination from '@/components/CollectionPagination'

type Args = {
  params: Promise<{ slug?: string }>
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>
}

const PAGE_SIZE = 24

export const generateMetadata = async ({ params }: Args): Promise<Metadata> => {
  const { slug = '' } = await params
  const user = await queryUserBySlug({ slug })
  return { title: user ? `Переклади ${user.nickname}` : 'Переклади' }
}

const UserTranslationsPage: React.FC<Args> = async ({ params, searchParams }) => {
  const { slug = '' } = await params
  const page = Math.max(1, Number((await searchParams)?.page) || 1)
  const user = await queryUserBySlug({ slug })

  // список перекладів — частина публічного профілю
  if (!user || !user.isPublic) return notFound()

  const books = await queryTranslatedBooks({ userId: user.id, page, limit: PAGE_SIZE })

  return (
    <div className="container-page flex flex-col gap-[22px] pt-2">
      <div className="flex flex-col gap-2">
        <Link
          href={`/profile/${user.slug}`}
          className="inline-flex min-h-11 w-fit items-center gap-1 text-[15px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          {user.nickname}
        </Link>
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="heading-display text-[30px] md:text-[44px]">Переклади</h1>
          {books.totalDocs > 0 && (
            <span className="text-[15px] text-muted-foreground">{books.totalDocs}</span>
          )}
        </div>
      </div>

      {books.docs.length > 0 ? (
        <CoverGrid>
          {books.docs.map((book) => (
            <BookCard key={book.id} book={book} />
          ))}
        </CoverGrid>
      ) : (
        <Tile className="flex flex-col items-center gap-2 px-6 py-12 text-center">
          <span className="heading-display text-xl">Тут поки порожньо</span>
          <span className="max-w-md text-[15px] text-muted-foreground">
            {page > 1
              ? 'На цій сторінці перекладів немає.'
              : `${user.nickname} ще не має перекладів на сайті.`}
          </span>
        </Tile>
      )}

      {books.totalPages > 1 && (
        <div className="mt-4">
          <CollectionPagination totalPages={books.totalPages} />
        </div>
      )}
    </div>
  )
}

export default UserTranslationsPage
