import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="hidden h-4 w-80 md:block" />
        </div>
        <Skeleton className="h-8 w-28 rounded-lg" />
      </div>
      <Skeleton className="h-14 w-full rounded-2xl" />
      <Skeleton className="h-10 w-[30rem] max-w-full rounded-lg" />
      <div className="grid gap-4 lg:grid-cols-12">
        <Skeleton className="h-[28rem] rounded-2xl lg:col-span-7" />
        <Skeleton className="h-[28rem] rounded-2xl lg:col-span-5" />
      </div>
      <Skeleton className="h-24 w-full rounded-2xl" />
    </div>
  );
}
