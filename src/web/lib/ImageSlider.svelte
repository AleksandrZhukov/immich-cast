<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import axios from 'redaxios';
  import SlideItem from './SlideItem.svelte';
  import SlideActionDialog from './SlideActionDialog.svelte';
  import { type ImageInfo, type Slide, SlideType } from './types';

  const { slideInterval = 10000 } = $props();
  const LOAD_THRESHOLD = 2;
  const MAX_IMAGES = 15;
  // Live slides advance when their clips finish; this only guards a stalled clip.
  const LIVE_MAX_MS = 60000;

  let images = $state<Array<Slide>>([]);
  let currentIndex = $state(0);
  let isLoading = $state(true);
  let isTransitioning = $state(false);
  let isFetchingMore = $state(false);

  let touchStartX = $state(0);
  let touchEndX = $state(0);
  let isDragging = $state(false);
  let dragOffset = $state(0);
  let actionCandidate = $state<ImageInfo | null>(null);
  let hiddenIds = $state(new Set<string>());

  let advanceTimer: ReturnType<typeof setTimeout> | undefined;
  // Live items on the current slide whose clip has finished; reset per slide.
  let liveDoneIds = new Set<string>();
  let mounted = $state(false);

  async function fetchImages(append = false) {
    if (isFetchingMore) return;

    try {
      isFetchingMore = true;
      const response = await axios.get<Slide[]>('/api/slides');

      if (response.data && response.data.length > 0) {
        const newImages = response.data;

        if (append) {
          const existingIds = new Set(images.map((img) => img.id));
          const uniqueNewImages = newImages.filter((img) => !existingIds.has(img.id));

          if (uniqueNewImages.length > 0) {
            const combined = [...images, ...uniqueNewImages];
            images = combined.slice(-MAX_IMAGES);

            const removedCount = combined.length - images.length;
            currentIndex = Math.max(0, currentIndex - removedCount);
          }
        } else {
          images = [...newImages];
        }
      }
    } catch (error) {
      console.error('Error fetching images:', error);
    } finally {
      isFetchingMore = false;
      if (!append) {
        isLoading = false;
      }
    }
  }

  function nextSlide() {
    if (images.length === 0 || isTransitioning) return;

    // An out-of-range currentIndex renders every slide opacity:0 (a black screen); stay put and keep extending the deck.
    if (currentIndex >= images.length - 1) {
      fetchImages(true);
      scheduleAdvance();
      return;
    }

    isTransitioning = true;

    currentIndex = currentIndex + 1;
    liveDoneIds = new Set();

    if (images.length - currentIndex <= LOAD_THRESHOLD) {
      fetchImages(true);
    }

    setTimeout(() => {
      isTransitioning = false;
    }, 300);

    scheduleAdvance();
  }

  function prevSlide() {
    if (images.length === 0 || isTransitioning || currentIndex === 0) return;

    isTransitioning = true;

    currentIndex = currentIndex - 1;
    liveDoneIds = new Set();

    setTimeout(() => {
      isTransitioning = false;
    }, 300);

    scheduleAdvance();
  }

  function pendingLiveCount() {
    const items: ImageInfo[] = images[currentIndex]?.items ?? [];
    return items.filter((i) => i.livePhotoVideoId && !hiddenIds.has(i.id) && !liveDoneIds.has(i.id)).length;
  }

  function scheduleAdvance() {
    clearTimeout(advanceTimer);
    if (actionCandidate) return;
    advanceTimer = setTimeout(nextSlide, pendingLiveCount() ? LIVE_MAX_MS : slideInterval);
  }

  function onLiveDone(image: ImageInfo) {
    // A clip aborting as its slide leaves can report late; ignore other slides.
    if (!images[currentIndex]?.items.some((i) => i.id === image.id)) return;
    liveDoneIds.add(image.id);
    if (!actionCandidate && pendingLiveCount() === 0) nextSlide();
  }

  function onActionRequest(image: ImageInfo) {
    actionCandidate = image;
    clearTimeout(advanceTimer);
  }

  function dismissAction() {
    actionCandidate = null;
    scheduleAdvance();
  }

  // Both archive and exclude hide the photo from the slideshow; locally we just
  // mark it hidden so it greys out / disappears immediately. The difference is
  // server-side: archive flips Immich visibility, exclude only persists locally.
  async function runAction(endpoint: 'archive' | 'exclude') {
    const target = actionCandidate;
    actionCandidate = null;
    scheduleAdvance();
    if (!target) return;
    try {
      await axios.post(`/api/images/${target.id}/${endpoint}`);
      hiddenIds = new Set([...hiddenIds, target.id]);
    } catch (e) {
      console.error(`Error running ${endpoint} on image:`, e);
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft') {
      prevSlide();
    } else if (event.key === 'ArrowRight') {
      nextSlide();
    }
  }

  function handleTouchStart(e: TouchEvent) {
    if (isTransitioning || images.length <= 1) return;

    touchStartX = e.touches[0].clientX;
    touchEndX = touchStartX; // Reset end position
    isDragging = true;
    dragOffset = 0;

    clearTimeout(advanceTimer);
  }

  function handleTouchMove(e: TouchEvent) {
    if (!isDragging) return;

    touchEndX = e.touches[0].clientX;
    dragOffset = touchEndX - touchStartX;
  }

  function handleTouchEnd() {
    if (!isDragging) return;

    isDragging = false;
    const swipeDistance = touchEndX - touchStartX;
    const threshold = window.innerWidth * 0.15;

    if (swipeDistance > threshold) {
      dragOffset = 0;
      prevSlide();
    } else if (swipeDistance < -threshold) {
      dragOffset = 0;
      nextSlide();
    } else {
      dragOffset = 0;
      setTimeout(() => {
        isTransitioning = false;
      }, 250);
    }
    scheduleAdvance();
  }

  onMount(async () => {
    mounted = true;
    await fetchImages();
    scheduleAdvance();

    window.addEventListener('keydown', handleKeydown);
  });

  onDestroy(() => {
    window.removeEventListener('keydown', handleKeydown);
    clearTimeout(advanceTimer);
    mounted = false;
  });

  $effect(() => {
    // Re-arm the auto-advance whenever the slide interval or action-dialog state
    // changes — both are read inside scheduleAdvance, so list them
    // explicitly here instead of relying on transitive dependency tracking.
    // Guarded on `mounted` (now $state) so it doesn't race the initial fetch.
    void slideInterval;
    void actionCandidate;
    if (mounted) {
      scheduleAdvance();
    }
  });

  function getSlideOpacity(index: number) {
    if (!isDragging) return index === currentIndex ? 1 : 0;

    const direction = dragOffset < 0 ? 1 : -1;
    const targetIndex = currentIndex + direction;

    if (index === currentIndex) {
      return 1 - Math.min(Math.abs(dragOffset / window.innerWidth), 1);
    } else if (index === targetIndex) {
      return Math.min(Math.abs(dragOffset / window.innerWidth), 1);
    }

    return 0;
  }

  function getSlideScale(index: number) {
    const minScale = 0.93;

    if (!isDragging) return index === currentIndex ? 1 : minScale;

    const progress = Math.min(Math.abs(dragOffset / window.innerWidth), 1);
    const direction = dragOffset < 0 ? 1 : -1;
    const targetIndex = currentIndex + direction;

    if (index === currentIndex) {
      return 1 - progress * (1 - minScale);
    } else if (index === targetIndex) {
      return minScale + progress * (1 - minScale);
    }

    return minScale;
  }
</script>

<div class="h-screen w-screen relative overflow-hidden">
  {#if isLoading}
    <div class="flex justify-center items-center h-full w-full">
      <div class="text-2xl">Loading...</div>
    </div>
  {:else if images.length === 0}
    <div class="flex justify-center items-center h-full w-full">
      <div class="text-2xl">No images available</div>
    </div>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="relative h-full w-full overflow-hidden touch-pan-y"
      ontouchstart={handleTouchStart}
      ontouchmove={handleTouchMove}
      ontouchend={handleTouchEnd}
      ontouchcancel={handleTouchEnd}
    >
      {#each images as image, index (image.id)}
        <div
          class="absolute h-full w-full ease-in-out will-change-auto"
          style="
  opacity: {getSlideOpacity(index)};
  z-index: {index === currentIndex ? 1 : 0};
  scale: {getSlideScale(index)};
  left: {Math.abs(currentIndex - index) <= 2 ? 0 : 2 * window.innerWidth}px;
  transition: {isDragging ? 'none' : 'opacity 0.7s, scale 0.7s '};
"
        >
          {#if image.type === SlideType.DOUBLE}
            <div class="flex w-full h-full gap-2">
              <SlideItem
                image={image.items[0]}
                class="flex-1 h-full"
                isActive={index === currentIndex}
                isHidden={hiddenIds.has(image.items[0].id)}
                duration={slideInterval}
                {onActionRequest}
                {onLiveDone}
              />
              <SlideItem
                image={image.items[1]}
                class="flex-1 h-full"
                isActive={index === currentIndex}
                isHidden={hiddenIds.has(image.items[1].id)}
                duration={slideInterval}
                {onActionRequest}
                {onLiveDone}
              />
            </div>
          {:else}
            <SlideItem
              image={image.items[0]}
              class="w-full h-full"
              isPortrait={image.isPortrait}
              isActive={index === currentIndex}
              isHidden={hiddenIds.has(image.items[0].id)}
              duration={slideInterval}
              {onActionRequest}
              {onLiveDone}
            />
          {/if}
        </div>
      {/each}

      {#if isFetchingMore}
        <div class="absolute top-4 right-4 bg-black/35 backdrop-blur-[2px] text-white px-2 py-1 rounded-full text-sm">
          Loading more...
        </div>
      {/if}
    </div>
  {/if}

  <SlideActionDialog
    open={actionCandidate !== null}
    onArchive={() => runAction('archive')}
    onExclude={() => runAction('exclude')}
    onCancel={dismissAction}
  />
</div>
