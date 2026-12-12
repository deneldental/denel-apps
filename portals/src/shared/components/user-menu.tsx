import { ChevronDown, Loader2, Lock, LogOut, UserRound } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { clearAlertedAppointments } from '@/features/appointments/alerted-appointments'
import { forgetSignedIn } from '@/features/auth/signed-in-hint'
import { lockStation } from '@/features/kiosk/lock-station'
import { clearTodaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { authClient } from '@/lib/auth-client'
import { roleLabel } from '@/lib/modules'
import { cn } from '@/lib/utils'
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/shared/components/ui/dropdown-menu'

export interface UserMenuUser {
  id?: string
  name?: string | null
  email?: string | null
  image?: string | null
  roleId?: string | null
  // better-auth admin plugin returns role as a plain string, not an object
  role?: string | null
}

function initialsOf(name: string): string {
  return name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)
}

/**
 * Current-user identity chip: avatar + name over role + dropdown caret.
 *
 * The name/role stack collapses below `md` so the trigger stays a compact
 * avatar + caret on narrow screens.
 */
export function UserMenu({ user, className }: { user: UserMenuUser | null; className?: string }) {
  const [isSigningOut, setIsSigningOut] = useState(false)
  // sessionStorage is synchronous, so this reads correctly on first render —
  // no effect needed, and `lockStation` full-page-navigates away
  // whenever it changes, so there's nothing to resync later.
  const [isKioskMode] = useState(() => sessionStorage.getItem('kiosk_mode') === 'true')

  const fullName = user?.name || 'User'
  const roleName = roleLabel(user?.roleId || user?.role)

  // One word for it everywhere (UX-20): the menu item, the toasts, My profile and the HR Sessions tab
  // all say "sign out".
  const handleSignOut = async () => {
    try {
      setIsSigningOut(true)
      toast.loading('Signing out…', { id: 'logout' })

      await authClient.signOut({
        fetchOptions: {
          onSuccess: () => {
            toast.success('Signed out successfully', { id: 'logout' })
            // Nobody is signed in on this browser now: the next visit goes straight to sign-in.
            forgetSignedIn()
            // The reload clears the page's memory but not today's sales draft, which is kept in this browser's
            // storage: remove it, so it is not the next person's.
            clearTodaySalesCart()
            // Nor does it clear the bell alerts that rang in this tab (sessionStorage survives a reload).
            clearAlertedAppointments()
            // Hard reload clears all client-side state/cache
            window.location.href = '/auth/login'
          },
          onError: (error) => {
            console.error('Sign-out error:', error)
            toast.error('Could not sign out. Please try again.', { id: 'logout' })
            setIsSigningOut(false)
          },
        },
      })
    } catch (error) {
      console.error('Sign-out error:', error)
      toast.error('Could not sign out. Please try again.', { id: 'logout' })
      setIsSigningOut(false)
    }
  }

  // Session still loading — keep the trigger's footprint so the header doesn't jump
  if (!user) {
    return (
      <div className={cn('flex items-center gap-2.5 px-2 py-1.5', className)}>
        <div className="h-9 w-9 shrink-0 animate-pulse rounded-full bg-muted" />
        <div className="hidden md:flex flex-col gap-1.5">
          <div className="h-3 w-24 animate-pulse rounded bg-muted" />
          <div className="h-2.5 w-16 animate-pulse rounded bg-muted" />
        </div>
      </div>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            'group flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors',
            'hover:bg-gray-100 dark:hover:bg-gray-800',
            'ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            'data-[state=open]:bg-gray-100 dark:data-[state=open]:bg-gray-800',
            className
          )}
        >
          <Avatar className="h-9 w-9 ring-1 ring-gray-200 dark:ring-gray-700">
            <AvatarImage src={user.image || undefined} alt={fullName} />
            <AvatarFallback className="text-xs font-medium">{initialsOf(fullName)}</AvatarFallback>
          </Avatar>

          <div className="hidden md:flex min-w-0 flex-col">
            <span className="truncate max-w-40 text-sm font-semibold leading-tight">
              {fullName}
            </span>
            <span className="truncate max-w-40 text-xs leading-tight text-muted-foreground">
              {roleName}
            </span>
          </div>

          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180" />
          <span className="sr-only">Toggle user menu</span>
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-64">
        <div className="flex items-center gap-2.5 px-2 py-2">
          <Avatar className="h-9 w-9 ring-1 ring-gray-200 dark:ring-gray-700">
            <AvatarImage src={user.image || undefined} alt={fullName} />
            <AvatarFallback className="text-xs font-medium">{initialsOf(fullName)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex flex-col">
            <span className="truncate text-sm font-semibold leading-tight">{fullName}</span>
            <span className="truncate text-xs leading-tight text-muted-foreground">{roleName}</span>
            {user.email && (
              <span className="truncate text-xs leading-tight text-muted-foreground">
                {user.email}
              </span>
            )}
          </div>
        </div>
        <DropdownMenuSeparator />
        {isKioskMode && (
          <>
            <DropdownMenuItem
              onClick={lockStation}
              className="cursor-pointer text-sky-700 dark:text-sky-300 font-medium"
            >
              <Lock className="mr-2 h-4 w-4" />
              Lock Station / Switch Doctor
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {/* P1-04 — every role's own page (route-access SELF_SERVICE_PREFIXES). */}
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link to="/profile">
            <UserRound className="mr-2 h-4 w-4" />
            My profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={handleSignOut}
          disabled={isSigningOut}
          className="cursor-pointer"
        >
          {isSigningOut ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Signing out…
            </>
          ) : (
            <>
              <LogOut className="mr-2 h-4 w-4" />
              Sign out
            </>
          )}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
