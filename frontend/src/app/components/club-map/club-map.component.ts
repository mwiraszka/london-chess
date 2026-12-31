import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  viewChild,
} from '@angular/core';

import { Club } from '@app/models';
import { GoogleMapsService } from '@app/services';

@Component({
  selector: 'lcc-club-map',
  template: `
    <!-- The whole map is the link, laid over it, so the map's own controls are kept out of
         reach and its text out of the link's name -->
    <div
      class="frame"
      inert>
      <div
        #mapContainer
        class="map"
        [id]="club().id + '-location'">
      </div>
    </div>
    <a
      [attr.aria-label]="'Open ' + club().name + ' in Google Maps (opens in a new tab)'"
      [href]="club().mapUrl"
      rel="noopener noreferrer"
      target="_blank">
    </a>
  `,
  styles: `
    :host {
      position: relative;
      width: 100%;
      min-width: 280px;
      border-radius: var(--radius-sm);
      border: 3px solid var(--lcc-map-border);

      &:hover {
        border-color: var(--color-text-link);
      }
    }

    // Out of the flow, filling the frame the card gives it, so nothing the map draws
    // inside, even for a moment while it sets up, can change the card's height
    .frame,
    a {
      position: absolute;
      inset: 0;
    }

    // Its own stacking context, so nothing the map stacks can rise above the link
    .frame {
      z-index: 0;
    }

    a {
      z-index: 1;
    }

    .map {
      width: 100%;
      height: 100%;
      border-radius: var(--radius-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClubMapComponent implements AfterViewInit {
  private readonly googleMaps = inject(GoogleMapsService);

  readonly mapContainer = viewChild.required<ElementRef<HTMLDivElement>>('mapContainer');

  readonly club = input.required<Club>();

  public ngAfterViewInit(): void {
    this.initMap();
  }

  private async initMap(): Promise<void> {
    const mapOptions: google.maps.MapOptions = {
      cameraControl: false,
      center: this.club().location,
      clickableIcons: false,
      draggable: false,
      keyboardShortcuts: false,
      mapId: `${this.club().id}-location`,
      mapTypeControl: false,
      zoom: 15,
    };

    const map = await this.googleMaps
      .importLibrary('maps')
      .then(({ Map }) => new Map(this.mapContainer().nativeElement, mapOptions))
      .catch((error: unknown) =>
        console.error(`[LCC] Error creating Google Maps map: ${error}`),
      );

    if (map) {
      this.googleMaps
        .importLibrary('marker')
        .then(({ AdvancedMarkerElement }) => {
          new AdvancedMarkerElement({
            map,
            position: this.club().location,
          });
        })
        .catch((error: unknown) =>
          console.error(`[LCC] Error creating Google Maps advanced marker: ${error}`),
        );
    }
  }
}
